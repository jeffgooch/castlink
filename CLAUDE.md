# Building CastLink

A short guide for anyone who carries this project on, whether a person or an AI assistant. For what the app does, start with [README.md](README.md).

## How it fits together

1. A TV opens the CastLink screen, from the website or as an installed app. It makes its own secret key and shows a six-character code.
2. A phone or computer enters that code on the website once, and gets a token for that one TV.
3. The phone sends a video link. The website hands it to the TV, and the TV plays the video straight from where it lives.

Video never passes through the website. Links are held in memory for up to 10 minutes and are never saved or logged. There are no accounts and no database.

| Part | What it is |
|---|---|
| `relay.py` | The website and its small API. Python only, nothing to install |
| `downloads.py` | The `/get` guides (made from `docs/`) and the TV install files |
| `phone/home.html` | The front page, for visitors with no TV paired. Everyone else is sent on to `/remote` |
| `phone/setup.html` | `/setup`: asks which TV you have and walks you through it. Keep its steps in line with `docs/` |
| `phone/index.html` | `/remote`: the page where links are pasted. One file, no build step |
| `tv/` | The TV screen, shared by every TV except Roku |
| `tv/app.js` | Home screen, remote control, connection, full screen, updates |
| `tv/player.js`, `tv/grid.js` | One video, and 2 or 4 at once |
| `tv/stream.js` | Streams (hls.js), picture quality, slow connections |
| `android/` | The Fire TV, Google TV and Android TV app: a thin shell around `tv/` |
| `desktop/` | The Windows, Mac and Linux app: a small Rust window around `tv/`. `github-build.yml` says how to build all three |
| `roku/` | A separate Roku channel in BrightScript. It plays 1 box |
| `platform/` | LG and Samsung app settings, the logo and `icons.py`, which draws every icon from it |
| `build.py` | Makes the install files in `dist/` |
| `castlink.py`, `cast.py`, `mixer.py` | Optional: run it from a PC at home. The website does not use them |

## Run it

```
python relay.py
```

Open `http://localhost:8790/tv/` as the TV and `http://localhost:8790` as the phone, in two windows. Python 3.8 or newer is enough. On the home screen, the keyboard's arrows, Enter and Esc work like the remote.

To put your own copy online, see [docs/hosting.md](docs/hosting.md).

## Test before you release

There is no automatic test suite. Try these in two browser windows:

- Pair, play 1, 2 and 4 links, switch the sound, open a box full screen, and go Back until it stops. Nothing may be left over on the home screen.
- Skip, drag the bar, and try captions, full screen and mute, with a mouse and on a phone. Do it with a live stream too.
- Pick a quality, then go back to Auto. Do it again with the connection slowed down in the browser's developer tools.
- Send a link that does not work. Both screens should say why.
- Press **Unpair all phones** while another window keeps sending links.
- Make the window narrow, wide and short. The TV screen should stay centred and nothing should be cut off.

Then try it on a real TV. Browsers on a computer are far more forgiving.

## Release

1. Raise `versionCode` by 1 and set `versionName` in `android/AndroidManifest.xml`. Use the same version name in `platform/appinfo.json`, `platform/config.xml` and `roku/manifest`.
2. Run `python build.py`. It also updates `downloads/CastLink-Android.apk`. That needs a Java JDK and the Android SDK; `android/build_apk.py` says where it looks.
3. If the change matters on a computer, raise `build` by 1 in `downloads/desktop.json` first, then build the desktop apps again as `desktop/github-build.yml` says, and put them in `downloads/`. They do not update themselves, but they compare that number and show a **Download** button.
4. Commit and push. Render publishes the website by itself, and TVs with the Android app then show an **Update** button.

## Rules that are easy to break

- **`versionCode` only goes up.** TVs compare that number, not the version name. If it does not rise, no TV sees the update.
- **Never publish `android/castlink.keystore`, and never lose it.** It proves an update comes from you. TVs refuse an update signed with another one.
- **Making your own version?** Change `app.castlink` in `android/` to a name of your own and put your address in `site.txt`. Your first build makes your own keystore.
- **Everything in `tv/` must be old-style JavaScript (ES5):** `var` and `function`, no arrow functions, `let`, promises or template strings. The page runs on TVs from 2015. For the same reason, avoid CSS grid and `gap` in flex rows there, and give any blur a plain look for TVs without it. `phone/` can use modern code.
- **The TV screen is drawn at 1920x1080** and scaled to fit. Do not add layouts for other sizes.
- **Keep the Fire TV tile at 160x90 dp** (320x180 in `drawable-xhdpi`). Fire TV crops a larger one.
- **The Android app chooses its own download address.** Never let the page pass one in.
- **Pictures for GitHub must be sharp:** at least three times the width they are shown at. No SVG with a `filter`, as iPhones draw those blurry. Use WebP instead.
- **No secrets, personal details or real viewing links** in the code, pictures, tests or commit messages.
- CastLink only plays direct links. Do not add ways around copy protection, logins or paid services.

## Style

- Few parts, no frameworks, and nothing to install for the website.
- Words on screen are short and plain, and every error says what to do next.
- Dark blue background with gold for whatever is chosen or active. Panels are glass. Over video on the TV they are dark glass, and only the time bar blurs what is behind it.
- Comments say why, not what.
- Add anything borrowed to [THIRD-PARTY.md](THIRD-PARTY.md) with its licence.
