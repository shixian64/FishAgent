import tempfile
import unittest
from pathlib import Path

from check_runtime import inspect, mount_options


class Runtime(unittest.TestCase):
    def test_effective_mount_mode_and_persistence_requirements(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            helpers, binding, journal = (base / x for x in ("helpers", "binding.json", "journal"))
            helpers.mkdir()
            binding.touch()
            journal.mkdir()
            # Paths in the actual container have no spaces. Use synthetic Linux mountinfo
            # to verify parsing separately from local path style.
            mounts = mount_options(["12 1 8:1 /src /app/xgj ro,nosuid - ext4 /dev/x rw",
                                    "13 1 8:1 /key /run/secrets/fishagent-xgj.json ro - ext4 /dev/x rw",
                                    "14 1 8:1 /data /state rw - ext4 /dev/x rw"])
            local = {str(helpers): mounts["/app/xgj"], str(binding): mounts["/run/secrets/fishagent-xgj.json"]}
            def probe():
                return inspect(local, helpers, binding, journal)
            self.assertTrue(probe()["preview"])
            self.assertFalse(probe()["write"])
            for flags, fs in (({"rw"}, "tmpfs"), ({"rw"}, "overlay"), ({"ro"}, "ext4")):
                local[str(journal)] = flags, fs
                self.assertFalse(probe()["write"])
            local[str(journal)] = mounts["/state"]
            self.assertEqual(probe(), {"preview": True, "write": True, "issues": []})
            self.assertFalse((journal / "operations.sqlite3").exists())
            local[str(binding)] = {"rw"}, "ext4"
            self.assertFalse(probe()["preview"])
            self.assertFalse(probe()["write"])
