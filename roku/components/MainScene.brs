' CastLink for Roku. The PC draws the sound border into the picture, so this only has to
' play one stream, pass remote presses to the PC and do what the PC says.
sub init()
    m.video = m.top.findNode("video")
    m.note = m.top.findNode("note")
    m.busy = m.top.findNode("busy")
    m.home = m.top.findNode("home")
    m.site = "SITE_ADDRESS"
    address = m.top.findNode("address")
    address.text = "PC_ADDRESS"
    if m.site <> "" then
        parts = m.site.split("//")
        address.text = parts[parts.count() - 1]
        address.font.size = 84
    end if
    m.show = invalid
    m.tries = 0
    m.played = false
    m.lastError = ""
    m.video.observeField("state", "onVideo")
    m.link = CreateObject("roSGNode", "Link")
    m.link.observeField("command", "onCommand")
    m.link.observeField("connected", "drawHome")
    m.link.observeField("code", "drawHome")
    m.link.control = "RUN"
    m.retry = CreateObject("roSGNode", "Timer")
    m.retry.duration = 3
    m.retry.observeField("fire", "playCurrent")
    m.beat = CreateObject("roSGNode", "Timer")
    m.beat.duration = 3
    m.beat.repeat = true
    m.beat.observeField("fire", "report")
    m.beat.control = "start"
    drawHome()
    m.top.setFocus(true)
end sub

sub drawHome()
    m.askedUnpair = false
    if m.lastError <> "" then
        m.note.text = m.lastError
    else if m.site <> "" and m.link.connected then
        m.note.text = "Pairing code:  " + m.link.code + Chr(10) + "Enter it once. After that, send links from anywhere."
    else if m.site <> "" then
        m.note.text = "Connecting to CastLink... This can take a minute if it has been asleep."
    else if m.link.connected then
        m.note.text = "Pick 1, 2 or 4 boxes, paste your links, and they play here."
    else
        m.note.text = "Start CastLink on your PC. If its address changed, run build.py and install this again."
    end if
end sub

sub onCommand(event as object)
    c = event.getData()     ' not the field itself: two commands can arrive together
    if c.type = "play" then
        m.lastError = ""
        m.tries = 0
        m.played = false
        if m.site <> "" and c.items.count() > 1 then
            finish("Roku plays one link at a time. Choose 1 box on the page.")
            return
        end if
        mix = ""
        if c.mix <> invalid then mix = "http://PC_ADDRESS" + c.mix
        kind = ""
        if c.kind <> invalid then kind = c.kind
        audio = 0
        if c.audio <> invalid then audio = c.audio
        if kind = "page" then
            finish("That link is a web page, not a direct video link.")
            return
        end if
        m.show = { items: c.items, mix: mix, kind: kind, audio: audio, sel: audio, full: -1 }
        playCurrent()
    else if c.type = "wait" then
        m.show = invalid
        m.lastError = ""
        m.video.control = "stop"
        m.video.visible = false
        m.home.visible = true
        m.note.text = "Getting your boxes ready..."
        m.busy.visible = false
        send("status", { state: "waiting", boxes: c.items.count(), audio: 0, full: -1, error: "" })
    else if c.type = "fail" then
        finish(c.text)
    else if c.type = "stop" then
        stopAll()
    else if m.show = invalid then
        return
    else if c.type = "items" then
        m.show.items = c.items
    else if c.type = "audio" then
        pickAudio(c.value)
    else if c.type = "full" then
        if c.value < 0 then
            showAll()
        else
            goFull(c.value)
        end if
    else if c.type = "pause" then
        m.video.control = "pause"
    else if c.type = "resume" then
        m.video.control = "resume"
    else if c.type = "jump" then
        jump(c.value)
    else if c.type = "seek" then
        moveTo(c.value)
    end if
end sub

function playsMix() as boolean
    return m.show <> invalid and m.show.mix <> "" and m.show.full < 0
end function

function kindOf(url as string) as string
    path = LCase(url.split("?")[0])
    if Instr(1, LCase(url), "m3u8") > 0 then return "hls"
    if Right(path, 4) = ".mpd" then return "dash"
    if Right(path, 4) = ".mkv" or Right(path, 5) = ".webm" then return "mkv"
    if Right(path, 3) = ".ts" then return "ts"
    return "mp4"
end function

sub playCurrent()
    if m.show = invalid then return
    content = CreateObject("roSGNode", "ContentNode")
    if playsMix() then
        content.url = m.show.mix
        content.streamFormat = "hls"
        content.live = true
    else
        box = m.show.full
        if box < 0 then box = 0
        content.url = m.show.items[box]
        content.streamFormat = kindOf(content.url)
        if m.show.full < 0 and m.show.kind = "hls" then content.streamFormat = "hls"
    end if
    m.home.visible = false
    m.video.visible = true
    m.busy.visible = true
    m.video.content = content
    m.video.control = "play"
end sub

sub onVideo()
    if m.show = invalid then return
    state = m.video.state
    m.busy.visible = (state = "buffering")
    if state = "playing" then
        m.played = true
    else if state = "finished" and not playsMix() then
        playCurrent()       ' videos loop
        return
    else if state = "error" or state = "finished" then
        recover()
        return
    end if
    report()
end sub

sub recover()
    if not playsMix() and not m.played then
        if m.show.full >= 0 then
            showAll()
        else if m.site <> "" then
            finish("This Roku could not open that link. It may have expired, be a web page, or use a format Roku cannot play.")
        else
            send("tv", { action: "convert", items: m.show.items })  ' the PC converts what Roku cannot play
        end if
        return
    end if
    m.tries = m.tries + 1
    if m.tries > 6 then
        finish("The stream stopped and could not be reopened.")
        send("tv", { action: "stop" })
        return
    end if
    m.busy.visible = true
    if playsMix() and m.tries > 2 then
        action = "again"
        if m.show.items.count() = 1 then action = "convert"
        send("tv", { action: action, items: m.show.items })
    else
        m.retry.control = "start"
    end if
end sub

sub finish(text as string)
    m.show = invalid
    m.lastError = text
    m.retry.control = "stop"
    m.video.control = "stop"
    m.video.visible = false
    m.busy.visible = false
    m.home.visible = true
    drawHome()
    report()
end sub

sub stopAll()
    finish("")
    send("tv", { action: "stop" })
end sub

sub pickAudio(box as integer)
    if m.show.mix = "" or m.show.items.count() < 2 then return
    if box >= 0 then
        if m.show.items[box] = "" then return
        m.show.sel = box
    end if
    m.show.audio = box
    send("tv", { action: "audio", box: box })
    report()
end sub

sub goFull(box as integer)
    if m.show.mix = "" or m.show.items.count() < 2 or m.show.items[box] = "" then return
    pickAudio(box)
    m.show.full = box
    m.played = false
    playCurrent()
end sub

sub showAll()
    if m.show.full < 0 then return
    m.show.full = -1
    m.played = true
    playCurrent()
end sub

sub jump(seconds as integer)
    moveTo(m.video.position + seconds)
end sub

sub moveTo(spot as float)
    if playsMix() or m.video.duration <= 0 then return
    if spot > m.video.duration - 1 then spot = m.video.duration - 1
    if spot < 0 then spot = 0
    m.video.seek = spot
end sub

sub report()
    state = "idle"
    boxes = 0
    audio = 0
    full = -1
    if m.show <> invalid then
        state = m.video.state
        if state <> "playing" and state <> "paused" then state = "loading"
        boxes = m.show.items.count()
        audio = m.show.audio
        full = m.show.full
    else if m.note.text = "Getting your boxes ready..." then
        return
    end if
    length = 0
    if m.show <> invalid and not playsMix() then length = Int(m.video.duration)
    send("status", { state: state, time: Int(m.video.position), duration: length, boxes: boxes, audio: audio, full: full, seek: 1, error: m.lastError })
end sub

sub send(path as string, body as object)
    m.link.post = { path: path, body: body }
end sub

function onKeyEvent(key as string, press as boolean) as boolean
    if not press then return false
    if m.show = invalid then
        if key = "back" then
            m.top.exitApp = true
            return true
        end if
        if key = "options" and m.site <> "" and m.link.connected then
            if m.askedUnpair = true then
                m.askedUnpair = false
                m.lastError = ""
                send("unpair", {})
            else
                m.askedUnpair = true
                m.note.text = "Press * again to unpair every phone and computer, including yours. Press OK to cancel."
            end if
            return true
        end if
        if m.askedUnpair = true then
            m.askedUnpair = false
            drawHome()
            return true
        end if
        return false
    end if
    if playsMix() and m.show.items.count() > 1 then
        sel = m.show.sel
        if key = "back" then
            stopAll()
        else if key = "OK" then
            goFull(sel)
        else if key = "play" then
            if m.show.audio < 0 then
                pickAudio(sel)
            else
                pickAudio(-1)
            end if
        else if key = "left" and sel mod 2 = 1 then
            pickAudio(sel - 1)
        else if key = "right" and sel mod 2 = 0 then
            pickAudio(sel + 1)
        else if key = "up" and sel > 1 then
            pickAudio(sel - 2)
        else if key = "down" and sel + 2 < m.show.items.count() then
            pickAudio(sel + 2)
        else
            return false
        end if
        return true
    end if
    if key = "back" then
        if m.show.full >= 0 then
            showAll()
        else
            stopAll()
        end if
    else if key = "OK" or key = "play" then
        if m.video.state = "paused" then
            m.video.control = "resume"
        else
            m.video.control = "pause"
        end if
    else if key = "left" or key = "rewind" then
        jump(-10)
    else if key = "right" or key = "fastforward" then
        jump(10)
    else
        return false
    end if
    return true
end function
