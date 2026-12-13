"""Test configuration.

The database is set to in-memory BEFORE any app module is imported, because
`engine` reads GYMS_DB at import time. Pytest imports conftest before the test
modules, so this ordering holds.
"""

import os

os.environ["GYMS_DB"] = ":memory:"
os.environ["GYMS_HARNESS_TOKEN"] = "test-harness"
os.environ.pop("GYMS_DEV", None)
