"""Server tests run against a throw-away home folder (HOME is set before alba_server is imported)."""

import os
import sys
import tempfile
from pathlib import Path

HOME = Path(tempfile.mkdtemp(prefix="alba-test-home-"))
os.environ["HOME"] = str(HOME)
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "server"))
