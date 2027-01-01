# Hosting your own CastLink website

The website shows the link page and passes links to paired TVs. It is one small Python program with nothing to install, and it fits [Render](https://render.com)'s free plan. GitHub stores the code and Render runs it. GitHub Pages alone cannot do this, because it only serves files and cannot pass a link on to a TV.

## Put it online

1. Put this project in a GitHub repository.
2. Sign up at Render with your GitHub account.
3. Choose **New > Blueprint**, pick the repository, and approve it. Render reads `render.yaml` and does the rest.
4. Copy the address Render gives you, such as `https://castlink-tv.onrender.com`.

## The download page

`/get` on your website has the guides and install files for every TV. The LG, Samsung and Roku files are made there automatically for your address. The Fire TV and Android file is not: build it as below, then upload the new `downloads/CastLink-Android.apk` to GitHub. Until then the page says it is not ready.

The Windows, Mac and Linux apps are not made automatically either. `desktop/github-build.yml` explains how GitHub can build them for free: put your own address in it first. Then put the finished files in `downloads/`, with your address in `downloads/desktop.json`.

## Build the TV apps for your address

1. Put the address in a file called `site.txt` in the project folder.
2. Run `python build.py`.
   The Fire TV and Android file also needs a Java JDK and the Android SDK. `android/build_apk.py` says where it looks for them. Keep a backup of `android/castlink.keystore`: updates only install if they are signed with it.
3. Install the files from `dist` on your TVs using the guides.

## Good to know

- **Waking up:** free Render sites sleep after 15 minutes without a visitor, and take about a minute to wake up. So CastLink visits itself every 10 minutes. That uses up to 744 of the 750 free hours a month. If you run other free sites on the same Render account, set `CASTLINK_AWAKE` to `0` in Render's settings, or the hours can run out and Render stops them all until the next month.
- **Privacy:** links are kept in memory only until the TV collects them. They are not saved or logged by CastLink. Video never passes through the website.
- **Pairing:** each TV makes its own secret key. The website can only send to a TV for someone who has entered that TV's code. Wrong guesses are limited.
- **Unpairing:** **Unpair all phones** on a TV unpairs everyone from that TV. To unpair every TV at once, change `CASTLINK_SECRET` in Render's settings and pair again.
