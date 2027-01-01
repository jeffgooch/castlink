' Carries commands and reports. With a website built in, talks straight to that and shows
' a pairing code. Without one, talks to CastLink on the PC.
sub init()
    m.top.functionName = "run"
end sub

sub run()
    m.port = CreateObject("roMessagePort")
    m.top.observeField("post", m.port)
    m.site = "SITE_ADDRESS"
    strip = CreateObject("roRegex", "[^a-zA-Z0-9]", "g")
    info = CreateObject("roDeviceInfo")
    m.id = "roku" + strip.replaceAll(info.GetChannelClientId(), "")
    if m.site <> "" then
        store = CreateObject("roRegistrySection", "castlink")
        m.key = store.Read("key")
        if m.key = "" then m.key = freshKey()
    end if
    m.lastId = "0"
    sending = {}
    poll = ask(true)
    while true
        msg = wait(70000, m.port)       ' a free host can take a minute to wake up
        if msg = invalid then
            poll.AsyncCancel()
            m.top.connected = false
            poll = ask(true)
        else if type(msg) = "roSGNodeEvent" then
            data = msg.getData()
            body = data.body
            if m.site = "" then
                body.tv = m.id
                x = request("http://PC_ADDRESS/api/" + data.path)
            else if data.path = "unpair" then
                poll.AsyncCancel()
                x = request(m.site + "/api/unpair")
                body.key = m.key
                m.key = freshKey()          ' pairings belong to the key, so a new one ends them all
                m.top.connected = false
                m.top.code = ""
                poll = ask(true)
            else if data.path = "status" then
                body.key = m.key
                x = request(m.site + "/api/status")
            else
                x = invalid             ' only a PC understands the rest
            end if
            if x <> invalid then
                x.AsyncPostFromString(FormatJson(body))
                sending[x.GetIdentity().ToStr()] = x      ' kept until it finishes
            end if
        else if type(msg) = "roUrlEvent" then
            from = msg.GetSourceIdentity()
            if from = poll.GetIdentity() then
                reply = invalid
                if msg.GetResponseCode() = 200 then reply = ParseJson(msg.GetString())
                if reply = invalid then
                    m.top.connected = false
                    sleep(3000)
                else
                    if reply.code <> invalid then m.top.code = Left(reply.code, 3) + " " + Mid(reply.code, 4)
                    m.top.connected = true
                    for each c in reply.commands
                        m.lastId = c.id.ToStr()
                        m.top.command = c
                    end for
                end if
                poll = ask(reply = invalid)
            else
                sending.Delete(from.ToStr())
            end if
        end if
    end while
end sub

function freshKey() as string
    strip = CreateObject("roRegex", "[^a-zA-Z0-9]", "g")
    info = CreateObject("roDeviceInfo")
    key = LCase(strip.replaceAll(info.GetRandomUUID() + info.GetRandomUUID(), ""))
    store = CreateObject("roRegistrySection", "castlink")
    store.Write("key", key)
    store.Flush()
    return key
end function

function request(url as string) as object
    x = CreateObject("roUrlTransfer")
    x.SetUrl(url)
    x.SetMessagePort(m.port)
    if Left(url, 6) = "https:" then
        x.SetCertificatesFile("common:/certs/ca-bundle.crt")
        x.InitClientCertificates()
    end if
    x.RetainBodyOnError(true)
    return x
end function

function ask(hello as boolean) as object
    if m.site <> "" then
        x = request(m.site + "/api/poll")
        flag = "false"
        if hello then flag = "true"
        x.AsyncPostFromString("{" + Chr(34) + "key" + Chr(34) + ":" + Chr(34) + m.key + Chr(34) + "," + Chr(34) + "name" + Chr(34) + ":" + Chr(34) + "Roku TV" + Chr(34) + "," + Chr(34) + "ack" + Chr(34) + ":" + m.lastId + "," + Chr(34) + "hello" + Chr(34) + ":" + flag + "}")
        return x
    end if
    url = "http://PC_ADDRESS/api/poll?marker=1&tv=" + m.id + "&ack=" + m.lastId + "&name=Roku%20TV"
    if hello then url = url + "&hello=1"
    x = request(url)
    x.AsyncGetToString()
    return x
end function
