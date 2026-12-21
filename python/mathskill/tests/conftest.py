"""Let the processes that tests start find the package, also where it is not installed."""

import os
from pathlib import Path

os.environ["PYTHONPATH"] = str(Path(__file__).parents[1] / "src")
