import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'src'))
from obsidian_tldraw_bridge.api import Bridge
from obsidian_tldraw_bridge.obsidian import BridgeError
from obsidian_tldraw_bridge.cli import main


class SharedApiTest(unittest.TestCase):
    def test_open_full_requires_a_boolean_before_connecting(self):
        factory = Mock()
        bridge = Bridge('V', client_factory=factory)
        for full in (None, 0, 1, 'false', []):
            with self.subTest(full=full), self.assertRaises(BridgeError) as failure:
                bridge.call('open', {'path': 'a.md', 'full': full})
            self.assertEqual(failure.exception.code, 'INVALID_INPUT')
        factory.assert_not_called()
        args = {'path': 'a.md', 'currentPageId': 'page:a', 'full': False}
        bridge.call('open', args)
        factory.return_value.call.assert_called_once_with('open', args, None)

    def test_edit_preview_is_validated_before_connecting(self):
        factory = Mock()
        bridge = Bridge('V', client_factory=factory)
        output = str(Path.cwd() / 'review.webp')
        for preview in (None, [], {}, {'output': None}, {'output': True}, {'output': str(Path.cwd())},
                        {'output': 'a.md'}, {'output': output, 'format': 'png'},
                        {'output': output, 'path': 'other.md'},
                        {'output': output, 'revision': 'stale'},
                        {'output': output, 'format': 'png', 'quality': .9},
                        {'output': output, 'scale': 0},
                        {'output': output, 'bounds': {'x': 0, 'y': 0, 'w': -1, 'h': 3}},
                        {'output': output, 'ids': ['shape:a'], 'bounds': {}},
                        {'output': str(Path.cwd() / 'missing-directory' / 'out.webp')}):
            with self.subTest(preview=preview), self.assertRaises(BridgeError) as failure:
                bridge.call('apply', {'path': 'a.md', 'revision': 'r',
                                     'operations': [], 'preview': preview})
            self.assertEqual(failure.exception.outcome, 'not_applied')
        factory.assert_not_called()

    def test_edit_preview_cli_and_api_share_one_retained_request(self):
        factory = Mock()
        output = str(Path.cwd() / 'review.webp')
        operations = [{'op': 'updateShapes', 'shapes': [{'id': 'shape:a', 'type': 'geo', 'x': 20}]}]
        args = {'path': 'a.md', 'revision': 'r', 'pageId': 'page:a', 'operations': operations,
                'preview': {'output': output, 'bounds': {'x': 0., 'y': 0., 'w': 500., 'h': 300.},
                            'scale': .8, 'format': 'webp', 'quality': .9}}
        result = {'revision': 'after', 'persistence': {'saved': True, 'revision': 'after'},
                  'preview': {'path': output, 'revision': 'after', 'sha256': 'hash'}}
        factory.return_value.call.return_value = result
        self.assertEqual(Bridge('V', client_factory=factory).call('apply', args, 'edit-preview'), result)
        factory.return_value.call.assert_called_once_with('apply', args, 'edit-preview')
        with patch('obsidian_tldraw_bridge.cli.Client') as client, \
                patch('sys.stdin', io.StringIO(json.dumps(operations))), contextlib.redirect_stdout(io.StringIO()) as stdout:
            client.return_value.call.return_value = result
            self.assertEqual(main(['--vault', 'V', '--request-id', 'edit-preview', 'apply', 'a.md',
                '--revision', 'r', '--page-id', 'page:a', '--input', '-', '--preview-output', output,
                '--preview-bounds', '0', '0', '500', '300', '--preview-scale', '.8',
                '--preview-format', 'webp', '--preview-quality', '.9']), 0)
            client.return_value.call.assert_called_once_with('apply', args, 'edit-preview')
            self.assertEqual(json.loads(stdout.getvalue()), result)

    def test_preview_output_directory_error_describes_the_actual_problem(self):
        factory = Mock()
        with self.assertRaises(BridgeError) as failure:
            Bridge('V', client_factory=factory).call('preview', {'path': 'a.md', 'output': str(Path.cwd())})
        self.assertEqual(failure.exception.code, 'INVALID_INPUT')
        self.assertIn('file, not a directory', str(failure.exception))
        factory.assert_not_called()

    def test_cli_preview_options_require_output_before_connecting(self):
        with patch('obsidian_tldraw_bridge.cli.Client') as client, \
                patch('sys.stdin', io.StringIO('[]')), contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(main(['--vault', 'V', 'apply', 'a.md', '--revision', 'r',
                                   '--input', '-', '--preview-scale', '.8']), 1)
            client.assert_not_called()

    def test_preview_format_and_quality_validation(self):
        factory = Mock()
        bridge = Bridge('V', client_factory=factory)
        for extra in ({'format': 'jpeg'}, {'format': None},
                      {'format': 'png', 'quality': .8},
                      *[{'format': 'webp', 'quality': q} for q in (True, None, '0.9', float('nan'), float('inf'), -1, 2, 10**1000)]):
            with self.subTest(extra=extra), self.assertRaises(BridgeError) as failure:
                bridge.call('preview', {'path': 'a.md', 'output': str(Path.cwd() / 'test.webp'), **extra})
            self.assertEqual(failure.exception.code, 'INVALID_INPUT')
        factory.assert_not_called()
        for quality in (0, .9, 1):
            bridge.call('preview', {'path': 'a.md', 'output': str(Path.cwd() / 'test.webp'),
                                    'format': 'webp', 'quality': quality})
            self.assertEqual(factory.return_value.call.call_args.args[1]['quality'], quality)
        bridge.call('preview', {'path': 'a.md', 'output': str(Path.cwd() / 'default.webp'), 'quality': .7})
        self.assertEqual(factory.return_value.call.call_args.args[1]['quality'], .7)

    @patch('obsidian_tldraw_bridge.api.load_image', return_value={})
    def test_oversized_integers_are_rejected_before_connecting(self, load_image):
        factory = Mock()
        with self.assertRaises(BridgeError) as failure:
            Bridge('V', timeout=10**400, client_factory=factory)
        self.assertEqual(failure.exception.code, 'INVALID_INPUT')
        bridge = Bridge('V', client_factory=factory)
        for action, args in (
            ('observe', {'bounds': {'x': 0, 'y': 0, 'w': 10**400, 'h': 1}}),
            ('insert-image', {'revision': 'r', 'x': 10**400, 'file': 'a.png'}),
        ):
            with self.subTest(action=action), self.assertRaises(BridgeError) as failure:
                bridge.call(action, {'path': 'a.md', **args})
            self.assertEqual(failure.exception.code, 'INVALID_INPUT')
            self.assertEqual(failure.exception.outcome, 'not_applied')
        load_image.assert_not_called()
        factory.assert_not_called()

    def test_validation_is_available_without_cli_or_transport(self):
        factory = Mock()
        bridge = Bridge('V', client_factory=factory)
        for action, args in [('apply', {'path': 'a.md'}),
                             ('observe', {'path': '../a.md'}),
                             ('observe', {'path': 'a.md', 'limit': 501}),
                             ('preview', {'path': 'a.md', 'bounds': {'x': 0, 'y': 0, 'w': 0, 'h': 3}})]:
            with self.subTest(action=action, args=args), self.assertRaises(BridgeError) as failure:
                bridge.call(action, args)
            self.assertEqual(failure.exception.code, 'INVALID_INPUT')
            self.assertEqual(failure.exception.outcome, 'not_applied')
        factory.assert_not_called()

    def test_apply_preserves_named_operations_and_request_identity(self):
        factory = Mock()
        bridge = Bridge('V', client_factory=factory)
        args = {'path': 'a.md', 'revision': 'r', 'operations': [{'op': 'deleteShapes', 'ids': ['shape:a']}]}
        bridge.call('apply', args, 'edit-1')
        factory.return_value.call.assert_called_once_with('apply', args, 'edit-1')

    def test_status_queries_instead_of_dispatching(self):
        factory = Mock()
        factory.return_value.status.return_value = {'status': 'running', 'id': 'edit-1'}
        self.assertEqual(Bridge('V', client_factory=factory).status('edit-1')['status'], 'running')
        factory.return_value.call.assert_not_called()

    def test_cli_reports_structured_errors(self):
        with patch('obsidian_tldraw_bridge.cli.Client') as client:
            client.return_value.call.side_effect = BridgeError('Save pending', code='SAVE_UNCONFIRMED',
                                                               outcome='applied', request_id='edit-1')
            output = io.StringIO()
            with contextlib.redirect_stderr(output):
                self.assertEqual(main(['--vault', 'V', 'saved', 'a.md']), 1)
            self.assertEqual(json.loads(output.getvalue())['error'], {
                'code': 'SAVE_UNCONFIRMED', 'message': 'Save pending', 'outcome': 'applied', 'requestId': 'edit-1'})

class InputContractTest(unittest.TestCase):
    def test_observe_validates_detail_flags_before_connecting(self):
        factory = Mock()
        bridge = Bridge('V', client_factory=factory)
        for options in ({'summary': 'false'}, {'summary': 1}, {'summary': None}, {'includeRichText': 0},
                        {'summary': True, 'includeRichText': True}):
            with self.subTest(options=options), self.assertRaises(BridgeError) as failure:
                bridge.call('observe', {'path': 'a.md', **options})
            self.assertEqual(failure.exception.code, 'INVALID_INPUT')
        factory.assert_not_called()
        args = {'path': 'a.md', 'summary': True, 'includeRichText': False, 'ids': ['shape:a']}
        bridge.call('observe', args)
        factory.return_value.call.assert_called_once_with('observe', args, None)

    def test_rejects_unknown_fields_and_unpinned_pagination_before_connecting(self):
        factory = Mock()
        bridge = Bridge('V', client_factory=factory)
        for args in ({'path': 'a.md', 'part': 'ignored'}, {'path': 'a.md', 'offset': 1},
                     {'path': 'a.md', 'offset': 1, 'revision': 'r'}):
            with self.subTest(args=args), self.assertRaises(BridgeError):
                bridge.call('observe', args)
        factory.assert_not_called()

class StyleSpecAndScriptResultTest(unittest.TestCase):
    def test_style_spec_validates_before_connecting(self):
        factory = Mock()
        bridge = Bridge('V', client_factory=factory)
        for args in ({'path': 'a.md'}, {'path': 'a.md', 'shapeType': ''},
                     {'path': 'a.md', 'shapeType': None}, {'path': 'a.md', 'shapeType': '  '},
                     {'path': '../a.md', 'shapeType': 'geo'},
                     {'path': 'a.md', 'shapeType': 'geo', 'revision': 'r'}):
            with self.subTest(args=args), self.assertRaises(BridgeError):
                bridge.call('style-spec', args)
        factory.assert_not_called()

    def test_style_spec_cli_and_api_use_the_same_contract(self):
        args = {'path': 'a.md', 'shapeType': 'geo'}
        result = {'path': 'a.md', 'shapeType': 'geo', 'properties': {'status': 'available', 'value': {}}}
        factory = Mock()
        factory.return_value.call.return_value = result
        self.assertEqual(Bridge('V', client_factory=factory).call('style-spec', args), result)
        factory.return_value.call.assert_called_once_with('style-spec', args, None)
        with patch('obsidian_tldraw_bridge.cli.Client') as client, contextlib.redirect_stdout(io.StringIO()) as output:
            client.return_value.call.return_value = result
            self.assertEqual(main(['--vault', 'V', 'style-spec', 'a.md', '--shape-type', 'geo']), 0)
            client.return_value.call.assert_called_once_with('style-spec', args, None)
            self.assertEqual(json.loads(output.getvalue()), result)

    def test_script_result_passes_through_cli_api_and_output_failure(self):
        for full in (False, True):
            result = {'path': 'a.md', 'scriptResult': {'hasValue': True, 'value': {'value': 42, 'text': '青😀'}},
                      'persistence': {'saved': True}}
            args = {'path': 'a.md', 'revision': 'r', 'code': 'return {value:42,text:"青😀"}'}
            if full:
                args['full'] = True
                result['records'] = []
            factory = Mock()
            factory.return_value.call.return_value = result
            self.assertEqual(Bridge('V', client_factory=factory).call('script', args, 'result-id'), result)
            argv = ['--vault', 'V', '--request-id', 'result-id', 'script', 'a.md', '--revision', 'r', '--input', '-']
            if full:
                argv.append('--full')
            for broken in (False, True):
                output = Mock() if broken else io.StringIO()
                if broken:
                    output.buffer = None
                    output.write.side_effect = BrokenPipeError('closed')
                with patch('obsidian_tldraw_bridge.cli.Client') as client, patch('sys.stdin', io.StringIO(args['code'])), \
                        contextlib.redirect_stdout(output), contextlib.redirect_stderr(io.StringIO()) as errors:
                    client.return_value.call.return_value = result
                    self.assertEqual(main(argv), 1 if broken else 0)
                    client.return_value.call.assert_called_once_with('script', args, 'result-id')
                    actual = json.loads(errors.getvalue())['error']['details']['result'] if broken else json.loads(output.getvalue())
                    self.assertEqual(actual, result)

class LanguageActionsTest(unittest.TestCase):
    def checkpoint(self):
        return {'diagramId': 'overview', 'editingSourcePageId': 'page:en',
                'languages': {'en': 'page:en', 'ja': 'page:ja'}, 'targetLanguage': 'ja',
                'kind': 'adopt', 'reason': 'Both pages inspected', 'reviewed': True}

    def test_language_cli_and_api_contract(self):
        data = self.checkpoint()
        with patch('obsidian_tldraw_bridge.cli.Client') as client, \
                patch('sys.stdin', io.StringIO(json.dumps(data))), contextlib.redirect_stdout(io.StringIO()):
            client.return_value.call.return_value = {'persistence': {'saved': True}}
            self.assertEqual(main(['--vault', 'V', '--request-id', 'review-1', 'language-checkpoint',
                                   'a.md', '--revision', 'r', '--input', '-']), 0)
            client.return_value.call.assert_called_once_with('language-checkpoint',
                {'path': 'a.md', 'revision': 'r', 'checkpoint': data}, 'review-1')
        with patch('obsidian_tldraw_bridge.cli.Client') as client, contextlib.redirect_stdout(io.StringIO()):
            client.return_value.call.return_value = {}
            self.assertEqual(main(['--vault', 'V', 'language-status', 'a.md', '--diagram-id', 'overview']), 0)
            client.return_value.call.assert_called_once_with('language-status', {'path': 'a.md', 'diagramId': 'overview'}, None)

    def test_invalid_checkpoints_fail_before_connecting(self):
        factory = Mock()
        bridge = Bridge('V', client_factory=factory)
        for change in ({'reviewed': False}, {'kind': 'automatic'}, {'reason': ''},
                       {'diagramId': '__proto__'}, {'languages': {'en': 'page:en', 'ja': 'page:en'}},
                       {'languages': ['en', 'ja']}, {'targetLanguage': 'en'}, {'extra': True}):
            with self.subTest(change=change), self.assertRaises(BridgeError):
                bridge.call('language-checkpoint', {'path': 'a.md', 'revision': 'r', 'checkpoint': {**self.checkpoint(), **change}})
        factory.assert_not_called()


class PreviewViewsTest(unittest.TestCase):
    def test_read_only_output_is_rejected_before_connecting(self):
        factory = Mock()
        bridge = Bridge('V', client_factory=factory)
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / 'locked.webp'
            target.write_bytes(b'original')
            preview = {'output': str(target)}
            target.chmod(0o444)
            try:
                for action, args in [('preview', preview), ('preview-many', {'outputs': [preview]}),
                                     ('apply', {'revision': 'r', 'operations': [], 'preview': preview})]:
                    with self.subTest(action=action):
                        with self.assertRaises(BridgeError) as error:
                            bridge.call(action, {'path': 'a.md', **args})
                        self.assertEqual(error.exception.code, 'INVALID_INPUT')
                        self.assertEqual(error.exception.outcome, 'not_applied')
            finally:
                target.chmod(0o600)
            with patch('os.access', return_value=False), self.assertRaises(BridgeError):
                bridge.call('preview', {'path': 'a.md', **preview})
            self.assertEqual(target.read_bytes(), b'original')
        factory.assert_not_called()

    def test_many_rejects_case_and_unicode_aliases_only_in_the_same_directory(self):
        factory = Mock()
        bridge = Bridge('V', client_factory=factory)
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'other').mkdir()
            for a, b in [('slide.png', 'SLIDE.PNG'), ('Café.png', 'CAFE\u0301.png')]:
                outputs = [{'format': 'png', 'output': str(root / name)} for name in (a, b)]
                with self.subTest(names=(a, b)), self.assertRaisesRegex(BridgeError, 'distinct'):
                    bridge.call('preview-many', {'path': 'a.md', 'outputs': outputs})
            factory.assert_not_called()
            outputs = [{'output': str(root / name)} for name in ('slide.webp', 'other/SLIDE.WEBP')]
            bridge.call('preview-many', {'path': 'a.md', 'outputs': outputs})
            factory.assert_called_once()

    def test_cli_and_api_share_page_and_many_preview_options(self):
        output = str(Path.cwd() / 'page.webp')
        outputs = [{'pageId': 'page:b', 'output': output, 'ids': ['shape:b'], 'scale': 2}]
        cases = [
            ('preview', {'path': 'a.md', 'pageId': 'page:b', 'output': output},
             ['preview', 'a.md', '--page-id', 'page:b', '--output', output]),
            ('preview-many', {'path': 'a.md', 'revision': 'r', 'outputs': outputs},
             ['preview-many', 'a.md', '--revision', 'r', '--input', '-']),
            ('state', {'path': 'a.md', 'recordType': 'shape'}, ['state', 'a.md', '--record-type', 'shape']),
        ]
        for action, args, argv in cases:
            with self.subTest(action=action):
                factory = Mock()
                Bridge('V', client_factory=factory).call(action, args, 'view')
                factory.return_value.call.assert_called_once_with(action, args, 'view')
                with patch('obsidian_tldraw_bridge.cli.Client') as client, \
                        patch('sys.stdin', io.StringIO(json.dumps(outputs))), contextlib.redirect_stdout(io.StringIO()):
                    client.return_value.call.return_value = {}
                    self.assertEqual(main(['--vault', 'V', '--request-id', 'view', *argv]), 0)
                    client.return_value.call.assert_called_once_with(action, args, 'view')

    def test_invalid_many_options_fail_before_connecting(self):
        factory = Mock()
        bridge = Bridge('V', client_factory=factory)
        good = {'pageId': 'page:b', 'output': str(Path.cwd() / 'page.webp')}
        for outputs in (None, {}, [], [good] * 33, [good, good], [None],
                        [good, {'output': 'a.md'}], [{**good, 'format': 'png'}],
                        [{**good, 'path': 'other.md'}], [{**good, 'revision': 'override'}],
                        [{**good, 'pageId': 'shape:a'}], [{**good, 'scale': 0}],
                        [{**good, 'format': 'png', 'quality': .9}],
                        [{**good, 'ids': ['shape:a'], 'bounds': {}}]):
            with self.subTest(outputs=outputs), self.assertRaises(BridgeError):
                bridge.call('preview-many', {'path': 'a.md', 'outputs': outputs})
        factory.assert_not_called()

    def test_empty_record_type_and_invalid_page_fail_before_connecting(self):
        factory = Mock()
        bridge = Bridge('V', client_factory=factory)
        for value in (None, '', ' ', True, []):
            with self.subTest(value=value), self.assertRaises(BridgeError):
                bridge.call('state', {'path': 'a.md', 'recordType': value})
            with self.subTest(value=value), self.assertRaises(BridgeError):
                bridge.call('preview', {'path': 'a.md', 'output': str(Path.cwd() / 'page.webp'), 'pageId': value})
        factory.assert_not_called()
