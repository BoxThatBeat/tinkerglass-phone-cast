# tinkerglass phone cast (test)

A test of one question: can a phone's browser play the DJI Goggles 3 live view that the
tinkerglass Screen Cast mod provides? A relay on a computer serves a page and the video to
any browser on the same network. Nothing here runs on the goggles.

Needs Node 22 or newer. No dependencies to install.

## 1. Without goggles: does the phone decode the stream?

`sample-liveview.h264` is 11 s recorded from the goggles (1920x1080, High profile, level 5.2,
about 45 fps, the idle screen with no drone linked).

```sh
node relay.mjs --file=sample-liveview.h264 --fps=45
```

Open the address it prints on the phone (same Wi-Fi as this computer). The page shows the
video and, in the corner, the player API in use, codec, fps, bitrate, how far behind live it
is, dropped frames, and any error.

## 2. With goggles on USB

Needs a tinkerglass checkout whose version matches what the goggles run (`pnpm install` done
in it, mods running on the goggles, Screen Cast installed):

```sh
node relay.mjs --tg=/path/to/tinkerglass
```

Goggles on tinkerglass 0.4.0 need the `v0.4.0` tag (`git worktree add --detach <dir> v0.4.0`);
the 0.5.0 tree refuses them ("needs protocol 2").

On NixOS the `usb` package only installs and loads with libudev on the library path:
`LD_LIBRARY_PATH=/run/current-system/sw/lib pnpm install --force`. The relay sets that path
for the `tg` it starts.

Any other H.264 Annex-B source works through `--stdin`. `--port=N` changes the port (8080).

## What has been checked

- The sample recording through relay and muxer decodes cleanly in ffmpeg, and plays in
  headless Chromium at 45 fps.
- Not yet: the live path from the goggles in one go, Safari on an iPhone, a stream with a
  drone linked (50 fps, up to 20 Mbit/s).

## Notes

- No password, no encryption: anyone on the network can watch while the relay runs.
- `/stream` is a plain HTTP response that never ends, made of records: `u32 length | u32 time
  stamp (ms) | u8 key frame | one Annex-B access unit`. The page turns them into fragmented
  MP4 (`mux.js`) for `MediaSource`, or `ManagedMediaSource` on iPhones. WebCodecs is not used:
  browsers only allow it on HTTPS or localhost.
- `check.mjs <relay url> <out.mp4> [frames]` muxes the stream the way the page does and writes
  an MP4, to inspect with ffprobe.
