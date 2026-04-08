# Phase-2 Deployment (Nginx + Production HLS)

This project supports two modes:

1. **Phase-1 (local/single server):** Express serves `/hls`
2. **Phase-2 (production):** Nginx serves `/hls`, Node handles API + Socket.IO only

## A) Backend env for Phase-2

Use these values in `LiveAzaanBackend/.env`:

```env
PORT=5000
PUBLIC_BASE_URL=https://live.example.com
HLS_BASE_URL=https://live.example.com/hls
HLS_SERVE_FROM_EXPRESS=false
HLS_OUTPUT_DIR=/dev/shm/live-azaan/hls
HLS_SEGMENT_DURATION=1
HLS_LIST_SIZE=6
HLS_SEGMENT_TYPE=fmp4
HLS_DELETE_THRESHOLD=2
HLS_FLAGS=delete_segments+independent_segments+append_list+program_date_time
```

Notes:
- `/dev/shm/...` is tmpfs on Linux.
- If tmpfs is not available yet, use a disk path (for example `/var/lib/live-azaan/hls`).

## B) Nginx

- Copy config from `deploy/nginx/live-azaan.conf`
- Update:
  - `server_name`
  - HLS `alias` path (must match `HLS_OUTPUT_DIR`)
  - proxy target if Node port is not `5000`

## C) CDN (optional at start, recommended as load grows)

- Use `deploy/cdn/cloudflare-rules.md`
- Key idea:
  - `.m3u8` -> no cache
  - `.m4s` / `.ts` -> cache

## D) FFmpeg profile now used by backend

The backend HLS pipeline is now tuned for audio-only production:
- input from `pipe:0` (WebSocket audio frames)
- AAC output
- configurable `fmp4`/`ts` via env
- rolling live playlist with delete segments

## E) Validation checklist

1. Start backend and verify:
   - `Live Azaan backend listening on port ...`
   - `LL-HLS public base: ...`
2. Start a masjid broadcast and check files appear under:
   - `/dev/shm/live-azaan/hls/live/<masjidId>/`
3. Open stream URL in browser/player:
   - `https://live.example.com/hls/live/<masjidId>/index.m3u8`
4. Confirm stop broadcast removes/rotates segments as expected.
