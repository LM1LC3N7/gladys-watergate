# Watergate Sonic (unofficial)

> **Paid licence.** This integration uses the **local API** of the Sonic, a
> licence sold by Watergate ("Local API", bought from Watergate and activated
> on your Sonic). Without it the Sonic does not answer these requests and the
> integration shows "the local API does not answer". The integration itself is
> free; the licence is between you and Watergate.

Reads the **Watergate Sonic** leak protection valve over your local network,
without the Watergate cloud: valve state, flow, pressure, water temperature,
water meter, power supply and the auto shut-off settings; shuts the water off
and, if you allow it, turns it on again.

Never tested with a real device: written from the official OpenAPI description
of the Sonic local API ("Sonic local API" 2026.1.0, docs.watergate.ai) and
tested against fake Sonics built from it.

Watergate and its logo are trademarks of their respective owner. This integration is unofficial and is not affiliated with Watergate, nor endorsed or sponsored by it.

## Setting up

1. Buy and activate the Local API licence for your Sonic (Watergate).
2. Give the Sonic a fixed IP address in your router.
3. In Gladys, open the integration, enter the address of each Sonic (at most
   4, separated by commas; `:port` only if it is not 80), save.
4. Open the **Discovery** tab and add the Sonic.

The status at the top of the configuration screen shows each address: the
Sonic read (end of its serial number, valve state), or why it is not
(no answer, connection refused, local API not answering, another error).

## What you get

| Feature                        | Meaning                                                              |
| ------------------------------ | -------------------------------------------------------------------- |
| Valve open                     | 1 open, 0 closed (opening, closing: left unknown)                    |
| Shut the water off             | button, see below                                                    |
| Turn the water on              | button, off by default, see below                                    |
| Water flowing                  | 1 while water flows                                                  |
| Flow                           | m³/h (the Sonic gives ml/min)                                        |
| Pressure                       | millibar                                                             |
| Water temperature              | °C                                                                   |
| Water meter                    | litres, lifetime total in the flow direction of the Sonic            |
| Volume of the current use      | litres since the water started flowing (0 when none)                 |
| On batteries                   | 1 when the Sonic runs on its batteries only                          |
| Auto shut-off on               | 1 when the auto shut-off of the Sonic is on                          |
| Auto shut-off volume, duration | its thresholds (litres, minutes), read only                          |
| Water cut by the auto shut-off | 1 while the Sonic reports an auto shut-off and its valve is not open |

A value the Sonic reports in error, or does not give, stays unknown: it is
never published as 0. The water meter is never published lower than the
highest value already published (kept in `/data`); if it goes down (a reset
of the Sonic), it is held and the status says so.

Each Sonic is read every 30 s by default (10 to 600 s in the configuration),
one request at a time. A Sonic answering with errors (5xx) is read again
60 s later, then 2 min, up to 1 h; the **Test the connection** button lifts
that pause (the next read still waits for the read interval). One Sonic that
does not answer never delays the others.

The integration never changes a setting of the Sonic: no network change, no
webhook, no reboot, no buzzer, no change to the auto shut-off thresholds.

## Shutting the water off

The **Shut the water off** button is never behind an option and is never a
switch (a "turn everything off" of a voice assistant or a scene on switches
cannot touch the valve). The only refusals are an unknown feature or a value
other than 1. A shutoff:

- leaves at once, even while the Sonic is paused after errors, before the
  configuration is read, or while `/data` cannot be written; a read in flight
  to that Sonic is cut for it; a turn-on of the same Sonic still waiting is
  cancelled; a turn-on already on the wire is let finish first (its answer,
  2.5 s at most), then the shutoff leaves;
- is kept, in memory and in `/data`, until a read of the same Sonic (same
  serial number) made after it left shows the valve **closed**: read back
  while Gladys waits for the answer, then 20 s after each send;
- is sent again when the valve is not seen closed: 3 times 20 s apart, then
  every 10 min ("held" in the status);
- is sent again after a restart of the integration, from `/data`, before the
  configuration is read;
- is given up 24 h after its first send that may have reached the Sonic
  (counted in this run of the integration: a restart starts the count again),
  or when you delete the device in Gladys. A given-up shutoff is named in the
  status.

The answer to Gladys comes within 3.5 s: "done, seen by the Sonic", "sent,
not seen closed yet: kept", "the Sonic did not take the shutoff now: kept",
or "address not known yet: kept" (a device whose Sonic has not been read
since the start and whose address is unknown: it leaves as soon as it is
read).

The price of "in doubt, the shutoff stays": if the Sonic could not be read
after a shutoff (network down) and you turn the water on with the Watergate
app meanwhile, the integration closes the valve again once the Sonic
answers, until it sees it closed. To drop a kept shutoff, delete the device
in Gladys and add it again from the Discovery tab.

## Turning the water on

Off by default: enable **Allow turning the water on** first. The **Turn the
water on** button then opens the valve only when:

- the option is on, at the click and again right before the request;
- `/data` has been read (a shutoff kept there is then known): while it cannot
  be read, nothing opens;
- no shutoff of this Sonic is kept (not seen closed yet);
- the Sonic has been read since the start and its reads are not paused after
  errors;
- a read made after the click answers in time, from the same Sonic (same
  serial number), with its valve **closed**;
- it leaves within 2 s of the click, and no shutoff was clicked since.

Otherwise the answer says why, followed by "Nothing sent". Already open (or
opening): "already open", nothing sent. Once sent, it is confirmed only by a
later read showing the valve open; the answer is "done", "sent, the valve is
opening" or "sent, without confirmation yet", and the status still follows it
5 s and 20 s after.

## Security

The local API of the Sonic has no password: any device on your network can
command the valve. Keep the Sonic on a trusted network. The integration keeps
nothing secret; `/data/watergate-state.json` holds only the shutoffs kept
(serial number, address, name, date) and the highest water meter published.

## Not done in this version

- The webhook of the Sonic (instant events): the integration reads at its
  interval instead.
- Changing the auto shut-off settings (read only).
- Battery voltage and Wi-Fi signal.

## To check on a real Sonic

- When the auto shut-off report clears (204) once the valve is open again.
- Whether the water meter of the device state ever goes down.
- The media types the firmware really answers with.
