'use strict';
// Runs the landing estimate off the main thread so the live camera view keeps moving.
self.window = self;
importScripts('video.js');
self.onmessage = e => {
  try { self.postMessage({ ok: true, est: BFVideo.estimate(e.data.tr, e.data.opts) }); }
  catch (err) { self.postMessage({ ok: false, err: err.message }); }
};
