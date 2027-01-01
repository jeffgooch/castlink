# Fire TV, Google TV and Android TV

You install CastLink on the TV itself with a free app called **Downloader**. It takes about five minutes, and you do not need a computer or a USB stick.

**Your TV's web browser works too.** [Open CastLink in it](tv-browser.md) with nothing to install. On Fire TV that is **Silk**. The app is the better choice if you will use CastLink often.

## Fire TV Stick, step by step

### 1. Check that your stick can install it

1. Press **Home**, then open **Settings** (the gear), **My Fire TV**, **About**.
2. Look at the software version. It should say **Fire OS**.

If it does not mention Fire OS, or says **Vega OS**, your stick cannot install apps this way. Some newer sticks are like this, starting with the Fire TV Stick 4K Select from 2025. Use the Silk browser instead.

### 2. Get Downloader

1. Press **Home**, choose **Find** (the magnifying glass) and search for **Downloader**.
2. Pick the one by **AFTVnews** with the orange icon. It is free.
3. Choose **Get** or **Download**, and wait until the button says **Open**.

### 3. Allow Downloader to install apps

Fire TV blocks this until you turn it on, and the setting is hidden at first.

1. Go back to **Settings**, **My Fire TV**, **About**.
2. Highlight the first item, your stick's name, and press **OK** 7 times. A message says you are now a developer.
3. Press **Back** once and open **Developer options**, which has now appeared in the list.
4. Open **Install unknown apps** and turn on **Downloader** only.

### 4. Install CastLink

1. Open **Downloader**. If it asks for access to files, choose **Allow**.
2. Select the address box, type exactly `YOUR-CASTLINK-ADDRESS/android` and press **Go**. **Leave out `https://`**, or the download may fail. The first try can take a minute if the website was asleep.
3. When the download finishes, choose **Install**, then **Open**.
4. If Downloader offers to delete the downloaded file, choose **Delete**. You do not need it any more.

### 5. Pair your phone

Scan the QR code on the TV with your phone's camera, paste a link and press **Play on TV**. See [How to use CastLink](how-to-use.md).

CastLink now appears with your other apps. You can turn **Install unknown apps** off again for Downloader.

## If something goes wrong

| What you see | What to do |
|---|---|
| **Your TV is not allowed to install unknown apps** | Do step 3, then open Downloader and enter the address again. |
| **Developer options** is not in the list | Press **OK** on your stick's name 7 times, fairly quickly, then press **Back** once. |
| Downloader is not listed under **Install unknown apps** | Open Downloader once first, then look again. If it is still missing, update your Fire TV (**About**, **Check for Updates**). A fault in 2026 hid it on some sticks. |
| The download does not start | Leave out `https://`. If Downloader's address box already has `http://` in it, typing `https://` after that makes an address that cannot work. Clear the box, type only `YOUR-CASTLINK-ADDRESS/android` with no spaces, wait up to a minute and press **Go** again. |
| The home screen still shows an old CastLink logo | The TV keeps its own copy. Restart it: **Settings**, **My Fire TV**, **Restart**. |
| **App not installed** | Delete any older CastLink from the TV and try again. You will need to pair again. |

## If Downloader is not available

Amazon removed Downloader from its store for a while in early 2026, and it could happen again. If you already have it, it keeps working. If not, use one of these:

**1. No install: the Silk browser.** [Open CastLink in Silk](tv-browser.md) and start watching. This is the easiest choice.

**2. From an Android phone.** Install **Send files to TV** on the Fire TV from the Appstore, and on your phone from Google Play. On the phone, open `YOUR-CASTLINK-ADDRESS/android` to download CastLink. Send that file to the TV, open it there and choose **Install**. In step 3, allow the app that opens the file instead of Downloader.

**3. From a computer**, with Google's free [Platform Tools](https://developer.android.com/tools/releases/platform-tools):

<!-- download -->

1. On the Fire TV, open **Developer options** (step 3) and turn on **ADB debugging**.
2. Find the TV's IP address in **Settings**, **My Fire TV**, **About**, **Network**.
3. Download CastLink on the computer from `YOUR-CASTLINK-ADDRESS/android`.
4. Run `adb connect` followed by that IP address, and choose **Allow** on the TV.
5. Run `adb install CastLink-Android.apk`.
6. Turn **ADB debugging** off again.

Only get Downloader from the Appstore, made by **AFTVnews**. There have been copies.

## Google TV and Android TV

1. Install **Downloader** from the Play Store.
2. Open it, enter `YOUR-CASTLINK-ADDRESS/android` without `https://` and choose **Install**.
3. The TV asks to allow installs from Downloader. Allow it, go back, and install.
4. Turn that permission off again afterwards.

This also covers Chromecast with Google TV, and TVs with Google TV built in, such as many Sony, TCL and Hisense models. You need Android 5.1 or newer. Android may warn that the app is not from a known developer. From 2027 Google plans to make installing such apps harder in more countries.

## Update CastLink

When there is a new version, a gold strip with an **Update** button appears at the top of CastLink's home screen.

1. Choose **Update** and wait for the download.
2. Choose **Install** on the next screen, then open CastLink again. Your pairing is kept.

The first time, the TV may say CastLink is not allowed to install apps. On Fire TV, open **Settings**, **My Fire TV**, **Developer options**, **Install unknown apps** and turn on **CastLink**. Then choose **Update** again. On Google TV and Android TV, follow the TV's own message to allow it.

**No Update button?** Older versions do not have it. Open Downloader once more, enter the same address and install the new version over the old one.

## Good to know

- How many boxes play at once depends on the device. Cheaper sticks may manage only one or two.
- Tested on a Fire TV Stick with Fire OS 7. Menu names vary a little between models. Google TV and Android TV have not been tested yet.
