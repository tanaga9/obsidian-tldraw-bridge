import contextlib
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'src'))
from obsidian_tldraw_bridge.cli import main


class JsonOutputTest(unittest.TestCase):
    def test_open_defaults_to_compact_utf8_and_requests_records_only_with_full(self):
        for flags in ([], ['--full']):
            args = {'path': '図 面.md'}
            result = {**args, 'revision': 'r'}
            if flags:
                args['full'] = True
                result['records'] = [{'id': 'page:a'}]
            with self.subTest(flags=flags), patch('obsidian_tldraw_bridge.cli.Client') as client, \
                    contextlib.redirect_stdout(io.StringIO()) as output:
                client.return_value.call.return_value = result
                self.assertEqual(main(['--vault', 'V', '--request-id', 'req', 'open', '図 面.md', *flags]), 0)
                client.return_value.call.assert_called_once_with('open', args, 'req')
                self.assertEqual(output.getvalue(), json.dumps(result, ensure_ascii=False, separators=(',', ':')) + '\n')

    def test_pretty_before_or_after_command_changes_only_formatting(self):
        result = {'records': [{'name': '図\nA'}]}
        for command in (['--pretty', 'open', 'a.md', '--full'], ['open', 'a.md', '--full', '--pretty']):
            with self.subTest(command=command), patch('obsidian_tldraw_bridge.cli.Client') as client, \
                    contextlib.redirect_stdout(io.StringIO()) as output:
                client.return_value.call.return_value = result
                self.assertEqual(main(['--vault', 'V', *command]), 0)
                client.return_value.call.assert_called_once_with('open', {'path': 'a.md', 'full': True}, None)
                self.assertEqual(output.getvalue(), json.dumps(result, ensure_ascii=False, indent=2) + '\n')

    def test_handled_errors_use_the_selected_json_format(self):
        for flags in ([], ['--pretty']):
            with self.subTest(flags=flags), contextlib.redirect_stderr(io.StringIO()) as errors:
                self.assertEqual(main(['--vault', 'V', 'state', '../bad.md', *flags]), 1)
                error = json.loads(errors.getvalue())
                self.assertEqual(error['error']['code'], 'INVALID_INPUT')
                formatting = {'indent': 2} if flags else {'separators': (',', ':')}
                self.assertEqual(errors.getvalue(), json.dumps(error, **formatting) + '\n')


class CreateCommandTest(unittest.TestCase):
    def test_create_dispatches_path_and_request_id_without_revision(self):
        with patch('obsidian_tldraw_bridge.cli.Client') as client:
            client.return_value.call.return_value = {'path': 'Drawings/project-plan.md', 'created': True}
            output = io.StringIO()
            with contextlib.redirect_stdout(output):
                code = main(['--vault', 'Documents', '--request-id', 'create-plan', 'create', 'Drawings/project-plan.md'])
            self.assertEqual(code, 0)
            client.return_value.call.assert_called_once_with('create', {'path': 'Drawings/project-plan.md'}, 'create-plan')
            self.assertTrue(json.loads(output.getvalue())['created'])

    def test_create_initial_body_is_forwarded_and_validated(self):
        with patch('obsidian_tldraw_bridge.cli.Client') as client, patch('sys.stdin', io.StringIO('Purpose\n')), contextlib.redirect_stdout(io.StringIO()):
            client.return_value.call.return_value = {'created': True}
            self.assertEqual(main(['--vault','V','--request-id','new','create','a.md','--body-input','-']),0)
            client.return_value.call.assert_called_once_with('create', {'path':'a.md','body':'Purpose\n'}, 'new')
        with patch('obsidian_tldraw_bridge.cli.Client') as client, patch('sys.stdin',io.StringIO('no newline')), contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(main(['--vault','V','create','a.md','--body-input','-']),1)
            client.assert_not_called()

    def test_create_rejects_invalid_paths_before_connecting(self):
        for path in ('../escape.md', '/absolute.md', 'folder/../escape.md', 'plan.tldr', 'folder\\plan.md'):
            with self.subTest(path=path), patch('obsidian_tldraw_bridge.cli.Client') as client:
                with contextlib.redirect_stderr(io.StringIO()):
                    self.assertEqual(main(['--vault', 'Documents', 'create', path]), 1)
                client.assert_not_called()


class EditOutputTest(unittest.TestCase):
    def test_real_broken_pipe_leaves_only_structured_stderr(self):
        source = '''
import sys
sys.path.insert(0, sys.argv[1])
from obsidian_tldraw_bridge import cli
class FakeClient:
    def __init__(self, *args): pass
    def call(self, *args): return {'path': 'plan.md', 'created': True}
cli.Client = FakeClient
sys.exit(cli.main(['--vault', 'V', '--request-id', 'created-note', 'create', 'plan.md']))
'''
        reader, writer = os.pipe()
        os.close(reader)
        with os.fdopen(writer, 'wb') as output:
            completed = subprocess.run([sys.executable, '-c', source,
                                        str(Path(__file__).resolve().parents[1] / 'src')],
                                       stdout=output, stderr=subprocess.PIPE)
        self.assertEqual(completed.returncode, 1, completed.stderr)
        failure = json.loads(completed.stderr)['error']
        self.assertEqual((failure['code'], failure['outcome'], failure['requestId']),
                         ('OUTPUT_FAILED', 'applied', 'created-note'))
        self.assertEqual(failure['details']['result'], {'path': 'plan.md', 'created': True})

    def test_output_io_failure_preserves_completed_edit_and_request_id(self):
        result = {'path': 'plan.md', 'revision': 'after-edit', 'persistence': {'saved': True}}
        for error in (OSError(28, 'No space left on device'), BrokenPipeError(32, 'Broken pipe')):
            for phase in ('write', 'flush'):
                for request_id in (None, 'completed-edit'):
                    with self.subTest(error=type(error).__name__, phase=phase, request_id=request_id):
                        output = Mock()
                        getattr(output.buffer, phase).side_effect = error
                        errors = io.StringIO()
                        argv = ['--vault', 'V']
                        if request_id:
                            argv += ['--request-id', request_id]
                        argv += ['script', 'plan.md', '--revision', 'before', '--input', '-']
                        with patch('obsidian_tldraw_bridge.cli.Client') as client, \
                                patch('sys.stdin', io.StringIO(';')), \
                                contextlib.redirect_stdout(output), contextlib.redirect_stderr(errors):
                            client.return_value.call.return_value = result
                            self.assertEqual(main(argv), 1)
                            client.return_value.call.assert_called_once_with(
                                'script', {'path': 'plan.md', 'revision': 'before', 'code': ';'}, request_id)
                        failure = json.loads(errors.getvalue())['error']
                        self.assertEqual((failure['code'], failure['outcome']), ('OUTPUT_FAILED', 'applied'))
                        self.assertEqual(failure.get('requestId'), request_id)
                        self.assertEqual(failure['details']['result'], result)
                        self.assertEqual(failure['details']['command'], 'script')

    def test_output_encoding_failure_preserves_result_in_error(self):
        result = {'path': 'plan.md', 'revision': 'after-edit', 'text': '\ud800'}
        with patch('obsidian_tldraw_bridge.cli.Client') as client, \
                patch('sys.stdin', io.StringIO(';')), \
                io.TextIOWrapper(io.BytesIO(), encoding='utf-8') as output, \
                io.TextIOWrapper(io.BytesIO(), encoding='utf-8') as errors, \
                contextlib.redirect_stdout(output), contextlib.redirect_stderr(errors):
            client.return_value.call.return_value = result
            self.assertEqual(main(['--vault', 'V', 'script', 'plan.md', '--revision', 'before', '--input', '-']), 1)
            failure = json.loads(errors.buffer.getvalue())['error']
            self.assertEqual((failure['code'], failure['outcome']), ('OUTPUT_FAILED', 'applied'))
            self.assertEqual(failure['details']['result'], result)

    def test_read_and_receipt_output_failures_preserve_their_results(self):
        for command, argument, method, result, outcome, request_id in (
                ('state', 'plan.md', 'call', {'revision': 'current'}, 'not_applied', None),
                ('status', 'pending-edit', 'status', {'status': 'running'}, 'unknown', 'pending-edit'),
                ('status', 'failed-edit', 'status', {'status': 'failed', 'failure': {'outcome': 'applied'}}, 'unknown', 'failed-edit'),
                ('forget', 'old-edit', 'forget', {'forgotten': True}, 'applied', 'old-edit')):
            with self.subTest(command=command, result=result):
                output = Mock()
                output.buffer.write.side_effect = BrokenPipeError(32, 'Broken pipe')
                errors = io.StringIO()
                with patch('obsidian_tldraw_bridge.cli.Client') as client, \
                        contextlib.redirect_stdout(output), contextlib.redirect_stderr(errors):
                    getattr(client.return_value, method).return_value = result
                    self.assertEqual(main(['--vault', 'V', command, argument]), 1)
                    self.assertEqual(getattr(client.return_value, method).call_count, 1)
                failure = json.loads(errors.getvalue())['error']
                self.assertEqual((failure['code'], failure['outcome']), ('OUTPUT_FAILED', outcome))
                self.assertEqual(failure.get('requestId'), request_id)
                self.assertEqual(failure['details']['result'], result)

    def test_input_file_io_failure_remains_unapplied(self):
        with tempfile.TemporaryDirectory() as directory, patch('obsidian_tldraw_bridge.cli.Client') as client, \
                contextlib.redirect_stderr(io.StringIO()) as errors:
            self.assertEqual(main(['--vault', 'V', 'script', 'plan.md', '--revision', 'before',
                                   '--input', str(Path(directory) / 'missing.js')]), 1)
            client.assert_not_called()
            failure = json.loads(errors.getvalue())['error']
            self.assertEqual((failure['code'], failure['outcome']), ('INVALID_INPUT', 'not_applied'))

    def test_compact_and_full_edit_requests(self):
        for command, source in (('batch', '[]'), ('script', ';')):
            for full in (False, True):
                with self.subTest(command=command, full=full), patch('obsidian_tldraw_bridge.cli.Client') as client:
                    client.return_value.call.return_value = {'path': 'plan.md', 'revision': 'next', 'changes': {'added': 0, 'updated': 0, 'removed': 0}}
                    argv = ['--vault', 'Documents', command, 'plan.md', '--revision', 'before', '--input', '-']
                    if full:
                        argv.append('--full')
                    output = io.StringIO()
                    with patch('sys.stdin', io.StringIO(source)), contextlib.redirect_stdout(output):
                        self.assertEqual(main(argv), 0)
                    expected = {'path': 'plan.md', 'revision': 'before'}
                    expected['operations' if command == 'batch' else 'code'] = [] if command == 'batch' else source
                    if full:
                        expected['full'] = True
                    client.return_value.call.assert_called_once_with(command, expected, None)
                    self.assertIn('changes', json.loads(output.getvalue()))


class FreehandCommandTest(unittest.TestCase):
    def test_plan_emits_stable_pass_manifest_without_connecting(self):
        source = json.dumps({'strokes': [{'id': 'shape:a', 'path': 'M0 0 L5 5'}]})
        results = []
        for _ in range(2):
            output = io.StringIO()
            with patch('obsidian_tldraw_bridge.cli.Client') as client, patch('sys.stdin', io.StringIO(source)), contextlib.redirect_stdout(output):
                self.assertEqual(main(['freehand-plan', '--input', '-']), 0)
                client.assert_not_called()
            results.append(json.loads(output.getvalue()))
        self.assertEqual(results[0]['manifest'], results[1]['manifest'])
        self.assertEqual(results[0]['manifest'][0]['strokeCount'], 1)
        self.assertEqual(len(results[0]['manifest'][0]['sha256']), 64)
        self.assertIn('do not prove', results[0]['recovery'])

    def test_curve_definitions_use_existing_revision_and_request_id_contract(self):
        source = json.dumps({'strokes': [{'id': 'shape:curve', 'part': 'detail', 'path': 'M0 0 Q10 20 20 0'}]})
        with patch('obsidian_tldraw_bridge.cli.Client') as client:
            client.return_value.call.return_value = {'revision': 'after'}
            with patch('sys.stdin', io.StringIO(source)), contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(main(['--vault', 'V', '--request-id', 'draw-curve', 'freehand',
                                       'plan.md', '--revision', 'before', '--input', '-', '--full']), 0)
            action, args, identity = client.return_value.call.call_args.args
            self.assertEqual((action, identity), ('script', 'draw-curve'))
            self.assertEqual(args['revision'], 'before')
            self.assertTrue(args['full'])
            self.assertIsInstance(args['code'], str)

    def test_invalid_curves_fail_before_connecting(self):
        with patch('obsidian_tldraw_bridge.cli.Client') as client:
            with patch('sys.stdin', io.StringIO('{"strokes": []}')), contextlib.redirect_stderr(io.StringIO()):
                self.assertEqual(main(['--vault', 'V', 'freehand', 'plan.md',
                                       '--revision', 'before', '--input', '-']), 1)
            client.assert_not_called()


class PreviewCommandTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory(prefix='bridge preview ')
        self.addCleanup(directory.cleanup)
        self.crop = str(Path(directory.name) / 'crop.webp')
        self.detail = str(Path(directory.name) / 'detail.webp')

    def test_context_bounds_are_forwarded(self):
        with patch('obsidian_tldraw_bridge.cli.Client') as client:
            client.return_value.call.return_value = {'path': self.crop}
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(main(['--vault', 'V', 'preview', 'plan.md', '--bounds',
                                       '-10', '20', '200', '150', '--output', self.crop]), 0)
            self.assertEqual(client.return_value.call.call_args.args[1]['output'], str(Path(self.crop).resolve()))
            self.assertEqual(client.return_value.call.call_args.args[1]['bounds'],
                             {'x': -10, 'y': 20, 'w': 200, 'h': 150})

    def test_unsafe_preview_paths_fail_before_connecting(self):
        note = Path(self.crop).with_suffix('.md')
        note.write_text('original', encoding='utf-8')
        link = note.with_name('alias.webp')
        os.link(note, link)
        for output, flags in [(note, []), (link, []), (self.crop, ['--format', 'png']),
                              (note.with_suffix('.png'), []), (note.with_suffix(''), [])]:
            with self.subTest(output=output), patch('obsidian_tldraw_bridge.cli.Client') as client:
                with contextlib.redirect_stderr(io.StringIO()) as stderr:
                    self.assertEqual(main(['--vault', 'V', 'preview', note.name, '--output', str(output), *flags]), 1)
                self.assertEqual(json.loads(stderr.getvalue())['error']['code'], 'INVALID_INPUT')
                client.assert_not_called()
        self.assertEqual(note.read_text(encoding='utf-8'), 'original')

    def test_invalid_bounds_fail_before_connecting(self):
        for bounds in [('nan', '0', '20', '20'), ('0', 'inf', '20', '20'),
                       ('0', '0', '0', '20'), ('0', '0', '20', '-1')]:
            with self.subTest(bounds=bounds), patch('obsidian_tldraw_bridge.cli.Client') as client:
                with contextlib.redirect_stderr(io.StringIO()):
                    self.assertEqual(main(['--vault', 'V', 'preview', 'plan.md', '--bounds',
                                           *bounds, '--output', self.crop]), 1)
                client.assert_not_called()

    def test_part_and_scale_are_forwarded(self):
        with patch('obsidian_tldraw_bridge.cli.Client') as client:
            client.return_value.call.return_value = {'path': self.detail}
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(main(['--vault', 'V', 'preview', 'plan.md', '--part', 'detail',
                                       '--scale', '3', '--output', self.detail]), 0)
            args = client.return_value.call.call_args.args[1]
            self.assertEqual(args['output'], str(Path(self.detail).resolve()))
            self.assertEqual(args['part'], 'detail')
            self.assertEqual(args['scale'], 3)

    def test_invalid_scale_fails_before_connecting(self):
        for scale in ('nan', 'inf', '0', '-1', '5'):
            with self.subTest(scale=scale), patch('obsidian_tldraw_bridge.cli.Client') as client:
                with contextlib.redirect_stderr(io.StringIO()):
                    self.assertEqual(main(['--vault', 'V', 'preview', 'plan.md', '--scale', scale,
                                           '--output', self.detail]), 1)
                client.assert_not_called()

    def test_webp_format_and_quality_are_forwarded(self):
        with patch('obsidian_tldraw_bridge.cli.Client') as client:
            client.return_value.call.return_value = {}
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(main(['--vault', 'V', 'preview', 'plan.md', '--format', 'webp',
                                       '--quality', '0', '--ids', 'shape:a', '--output', self.detail]), 0)
            args = client.return_value.call.call_args.args[1]
            self.assertEqual(args['format'], 'webp')
            self.assertEqual(args['quality'], 0)
            self.assertEqual(args['ids'], ['shape:a'])

    def test_default_format_accepts_quality_without_explicit_format(self):
        with patch('obsidian_tldraw_bridge.cli.Client') as client:
            client.return_value.call.return_value = {}
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(main(['--vault', 'V', 'preview', 'plan.md', '--quality', '0.7',
                                       '--output', self.detail]), 0)
            args = client.return_value.call.call_args.args[1]
            self.assertEqual(args['quality'], 0.7)
            self.assertNotIn('format', args)

    def test_invalid_quality_fails_before_connecting(self):
        for flags in (['--format', 'png', '--quality', '0.9'],
                      *[['--format', 'webp', '--quality', value] for value in ('nan', 'inf', '-1', '1.1')]):
            with self.subTest(flags=flags), patch('obsidian_tldraw_bridge.cli.Client') as client:
                with contextlib.redirect_stderr(io.StringIO()):
                    self.assertEqual(main(['--vault', 'V', 'preview', 'plan.md', '--output', self.detail, *flags]), 1)
                client.assert_not_called()


if __name__ == '__main__':
    unittest.main()

class TextFormattingCommandTest(unittest.TestCase):
    def test_text_flags_compile_to_one_apply_and_preserve_request_identity(self):
        with patch('obsidian_tldraw_bridge.cli.Client') as client, contextlib.redirect_stdout(io.StringIO()):
            client.return_value.call.return_value = {'revision': 'after'}
            self.assertEqual(main(['--vault', 'V', '--request-id', 'text-edit', 'format-text', 'a.md',
                '--revision', 'r', '--shape-id', 'shape:a', '--text', 'Ready', '--occurrence', '2',
                '--bold', '--no-italic', '--list', 'bullet',
                '--preview-output', str(Path.cwd() / 'text.webp')]), 0)
            action, args, identity = client.return_value.call.call_args.args
            self.assertEqual((action, identity), ('apply', 'text-edit'))
            self.assertEqual(args['operations'], [
                {'op': 'formatText', 'id': 'shape:a', 'text': 'Ready', 'marks': {'bold': True, 'italic': False}, 'occurrence': 2},
                {'op': 'setTextList', 'id': 'shape:a', 'list': 'bullet'}])
            self.assertEqual(args['revision'], 'r')
            self.assertEqual(args['preview']['output'], str(Path.cwd() / 'text.webp'))

    def test_incomplete_text_flags_do_not_connect(self):
        for flags in ([], ['--text', 'Ready'], ['--bold'], ['--list', 'bullet', '--occurrence', '1']):
            with self.subTest(flags=flags), patch('obsidian_tldraw_bridge.cli.Client') as client, contextlib.redirect_stderr(io.StringIO()):
                self.assertEqual(main(['--vault', 'V', 'format-text', 'a.md', '--revision', 'r', '--shape-id', 'shape:a', *flags]), 1)
                client.assert_not_called()

    def test_observe_summary_forwards_scope_and_pagination(self):
        with patch('obsidian_tldraw_bridge.cli.Client') as client, contextlib.redirect_stdout(io.StringIO()):
            client.return_value.call.return_value = {}
            self.assertEqual(main(['--vault', 'V', 'observe', 'a.md', '--summary', '--bounds', '-5', '0', '40', '50',
                                   '--limit', '10', '--offset', '10', '--revision', 'r', '--page-id', 'page:a']), 0)
            client.return_value.call.assert_called_once_with('observe', {
                'path': 'a.md', 'summary': True, 'bounds': {'x': -5, 'y': 0, 'w': 40, 'h': 50},
                'limit': 10, 'offset': 10, 'revision': 'r', 'pageId': 'page:a'}, None)

    def test_observe_summary_and_rich_text_are_exclusive(self):
        with patch('obsidian_tldraw_bridge.cli.Client') as client, contextlib.redirect_stderr(io.StringIO()):
            with self.assertRaises(SystemExit) as error:
                main(['--vault', 'V', 'observe', 'a.md', '--summary', '--rich-text'])
            self.assertEqual(error.exception.code, 2)
            client.assert_not_called()

    def test_observe_can_include_exact_rich_text(self):
        with patch('obsidian_tldraw_bridge.cli.Client') as client, contextlib.redirect_stdout(io.StringIO()):
            client.return_value.call.return_value = {}
            self.assertEqual(main(['--vault', 'V', 'observe', 'a.md', '--ids', 'shape:a', '--rich-text']), 0)
            client.return_value.call.assert_called_once_with('observe', {
                'path': 'a.md', 'ids': ['shape:a'], 'limit': 100, 'offset': 0, 'includeRichText': True}, None)
