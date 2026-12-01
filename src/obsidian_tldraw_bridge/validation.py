"""Numeric validation shared by request preparation and transport setup."""
import math


def is_finite_number(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return False
    try:
        return math.isfinite(value)
    except OverflowError:
        # Python integers can exceed the floating-point range used by the SDK.
        return False
