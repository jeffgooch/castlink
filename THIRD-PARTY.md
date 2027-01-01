# Open source used in CastLink

**[hls.js](https://github.com/video-dev/hls.js) 1.7.5**, Apache 2.0 ([licence](https://www.apache.org/licenses/LICENSE-2.0)). Plays streams in browsers and on Android, and is the backup on LG and Samsung. The code is in `vendor/hls.min.js`, its licence in `vendor/LICENSE-hls.js.txt`.

**[QR Code Generator for JavaScript](https://github.com/kazuhikoarase/qrcode-generator)** by Kazuhiko Arase, MIT (below). Draws the pairing QR code on the TV. The code is in `vendor/qrcode.js`.

**The Windows, Mac and Linux app** is built with [Tao and Wry](https://github.com/tauri-apps) from the Tauri project, Apache 2.0 or MIT. They and every library they use are listed with their licences in `desktop/LICENSES.txt`.

The only change to hls.js is that its source map comment was removed.

The idea of pairing by QR code came from [Mimo IPTV](https://github.com/mhassan9021/Mimo-IPTV-Lg-webos-tv-) and [Zencast](https://github.com/crazynomad/zencast), both MIT licensed. None of their own code is used.

QR Code is a registered trademark of DENSO WAVE INCORPORATED.

## Video in the pictures

- Big Buck Bunny, Sintel and Caminandes: Llamigos, © Blender Foundation ([bigbuckbunny.org](https://www.bigbuckbunny.org), [sintel.org](https://www.sintel.org), [caminandes.com](https://www.caminandes.com)), [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/)
- Charge and Sprite Fright, © Blender Studio ([studio.blender.org](https://studio.blender.org)), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)
- Rocket launch and spacewalk: NASA, which does not endorse CastLink

## MIT License (QR Code Generator for JavaScript)

Copyright (c) 2009 Kazuhiko Arase

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
