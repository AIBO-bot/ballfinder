"""Portrait (phone held upright) version of the slice shot, for app testing."""
import math, sys
from pathlib import Path
import synth, camera

HF = 2 * math.degrees(math.atan(math.tan(math.radians(69.4 / 2)) * 9 / 16))
_orig = camera.Camera.__init__
def _init(self, width=1920, height=1080, hfov_deg=69.4, **kw):
    _orig(self, width, height, HF if height > width else hfov_deg, **kw)
synth.Camera.__init__ = _init

shot = synth.Shot('portrait_slice', 60, 11.0, 2.5, 3300, 1500, wind=(1.0, 0.5, 0), cd_scale=0.98, seed=7,
                  width=1080, height=1920, pitch_deg=8.0, notes='세로 촬영, 슬라이스')
synth.generate(shot, Path(__file__).parent / 'out')
print('hfov', HF)
