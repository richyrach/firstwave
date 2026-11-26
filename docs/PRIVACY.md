# Privacy

A network of phones that know where they are is a surveillance risk if it's
built carelessly. Firstwave is built to need as little as possible.

## What a phone sends

| Message | Contents |
|---|---|
| heartbeat | a pseudonym, a location rounded to ~1 km, armed yes/no |
| trigger | the pseudonym, the rounded location, the onset time, a score, a peak value |
| amplitude update | the pseudonym, the onset time, a peak value |

The pseudonym is random and **changes every day** in the phone client, so the
server can't follow a phone from one day to the next.

## What a phone never sends

Its precise location, raw sensor data, phone number, account, contacts,
other apps, or anything about the person.

## What the server keeps

v0.1 keeps everything in memory only, and forgets a device's history after
30 days of silence. The live map shows phones as counts per 2 km cell, never
as individual dots.

## Advice for anyone running a server

- Serve it over HTTPS and don't log request bodies or IP addresses longer
  than you need for abuse protection.
- Publish what you store and for how long.
- Never join Firstwave data with other data about people.
