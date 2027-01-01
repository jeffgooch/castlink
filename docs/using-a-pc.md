# Using a PC (optional)

You do not need this for normal use. A Windows PC on the same network as the TV adds:

- **2 and 4 boxes on any TV.** The PC combines them into one picture, up to 1440p, at up to 60 pictures a second.
- **Formats the TV cannot play.** The PC converts them.
- **Casting to TVs with Google Cast**, such as some Vizio models.

It only works while the PC is on and CastLink is running.

## Set up

1. Install [Python](https://www.python.org/downloads/) 3.8 or newer and [ffmpeg](https://ffmpeg.org/download.html). You can put `ffmpeg.exe` in the CastLink folder.
2. Double-click **Start CastLink.bat** and leave the window open. If Windows asks about network access, allow **Private networks**.
3. Open the address shown in the window on your phone or computer. No pairing is needed on the same Wi-Fi.

To have the TV app use the PC, build it with the PC's address: `python build.py 192.168.1.20`, using your own address, and install that file on the TV.

If you also use the website, put its address in a file called `site.txt` in the CastLink folder.

## Vizio and other TVs with Google Cast

If your Vizio has Google Cast built in, a Windows PC on the same Wi-Fi can send it the video.

1. Turn the TV on, and set up CastLink on the PC as above.
2. Within a minute the PC window says **Found a TV to cast to**, and the TV appears on the link page.
3. Try one link first.

This also applies to Chromecast and other TVs with Google Cast. It has only been tested against a simulated TV, so please treat it as experimental. If the TV never appears, it does not accept casting this way.

## Safety

Anyone on your home network can open the PC's link page. Do not forward port 8787 on your router.
