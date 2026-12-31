# Big Cursor Finder

A GNOME Shell 46 extension: **double-tap Ctrl** and an animation shows you
(and anyone watching your screen) exactly where the mouse pointer is.

It's useful when you **record Loom videos, present, or share your screen**:
double-tap Ctrl to point viewers at a button, field or line of text.
All 12 designs are drawn by the GPU, so they stay smooth even while recording.

## The designs

| # | Design | Exact name | What it looks like | Good for |
|---|--------|------------|--------------------|----------|
| 1 | **Neon Lock-on** (default) | `neon` | Screen dims, neon rings collapse onto the cursor and a reticle locks on | Finding the cursor fast |
| 2 | Radar Sonar | `sonar` | Green radar screen with a sweeping beam and sonar pings | Fun / gaming look |
| 3 | Sniper HUD | `sniper` | Red crosshair lines slide in from the edges, brackets lock on | Pinpointing a tiny spot |
| 4 | Golden Hexagon | `hexagon` | Three gold hexagons spin and snap shut on the cursor | Fun / stylish look |
| 5 | Supernova | `supernova` | Rainbow sparks spiral in, then burst into light rays | Fun / celebration |
| 6 | Presenter Spotlight | `spotlight` | Everything dims except a neon circle around the cursor (~2 s) | Loom: "look here" |
| 7 | Neon Pulse | `pulse` | Cyan and magenta rings keep pulsing out of the cursor | Loom: drawing attention |
| 8 | Neon Box | `box` | Neon corner brackets frame the cursor | Loom: highlighting a button or field |
| 9 | Neon Arrows | `arrows` | Four arrows fly in and bounce, pointing at the cursor | Loom: "click here" |
| 10 | Highlighter Circle | `highlighter` | A yellow marker circle is hand-drawn around the cursor | Loom: circling something |
| 11 | Click Ripple | `ripple` | Soft blue ripples, like a tap indicator | Subtle click emphasis |
| 12 | Kamehameha | `kamehameha` | A fighter pops in at the left edge, charges an energy orb and fires a beam at the cursor | Fun / showing off |

You can also choose **Cycle through all designs** (exact name: `cycle`), which plays the next one on every double-tap.

## Step-by-step install

You need **GNOME Shell 46** (for example Ubuntu 24.04). Check your version with:

```sh
gnome-shell --version
```

**Step 1: Download the extension** into your extensions folder:

```sh
git clone https://github.com/AlyySync/cool-cursor-finder-for-linux.git \
  ~/.local/share/gnome-shell/extensions/big-cursor-finder@ali.local
```

(No git? Click **Code → Download ZIP** on GitHub, unzip it, and rename the folder to
`big-cursor-finder@ali.local` inside `~/.local/share/gnome-shell/extensions/`.)

**Step 2: Turn on GNOME's "locate pointer" Ctrl key.** The extension listens to it:

```sh
gsettings set org.gnome.desktop.interface locate-pointer true
```

(Or: *Settings → Accessibility → Pointing & Clicking → Locate Pointer* → on.)

**Step 3: Log out and log back in.** On Wayland, GNOME only loads new extensions at login.

**Step 4: Enable the extension:**

```sh
gnome-extensions enable big-cursor-finder@ali.local
```

(Or open the **Extensions** app and switch on *Big Cursor Finder*.)

**Step 5: Try it.** Tap **Ctrl** twice quickly (press and release, without holding
another key). The Neon Lock-on animation plays around your cursor.

## Step-by-step: choose a design

1. Open the **Extensions** app (or run `gnome-extensions prefs big-cursor-finder@ali.local`).
2. Click the **⚙ settings** button next to *Big Cursor Finder*.
3. Pick a design from the **Design** list.
4. Optionally turn on **Show design name** to see the name next to the cursor.
5. Close the window and double-tap Ctrl. The new design is used right away, without logging out.

**Tip for trying them all:** choose *Cycle through all designs* and turn on
*Show design name*. Double-tap Ctrl repeatedly to see each one with its name, then pick your favourite.

### Change the design from the terminal

Use the design's **exact name** from the table above (all lowercase). For example, to switch to Supernova:

```sh
gsettings --schemadir ~/.local/share/gnome-shell/extensions/big-cursor-finder@ali.local/schemas \
  set org.gnome.shell.extensions.big-cursor-finder design supernova
```

Replace `supernova` with any of these:
`neon`, `sonar`, `sniper`, `hexagon`, `supernova`, `spotlight`, `pulse`, `box`, `arrows`,
`highlighter`, `ripple`, `kamehameha`, `cycle`.

To see which design is active now:

```sh
gsettings --schemadir ~/.local/share/gnome-shell/extensions/big-cursor-finder@ali.local/schemas \
  get org.gnome.shell.extensions.big-cursor-finder design
```

## Using it in Loom / screen recordings

1. Pick a presenting design: **Presenter Spotlight**, **Neon Box**, **Neon Arrows** or **Highlighter Circle**.
2. Turn **Show design name** *off*, so no label appears in your video.
3. Start recording. When you want viewers to look somewhere, move the mouse there and double-tap Ctrl.

## Troubleshooting

- **Nothing happens / you only see GNOME's small default circle:** the extension isn't running.
  Check it with `gnome-extensions info big-cursor-finder@ali.local`. It should say `State: ACTIVE`.
  If it says `ERROR`, see the log with
  `journalctl --user -b | grep -i big-cursor` and open an issue with that output.
- **Double-tapping Ctrl does nothing at all:** make sure Step 2 (locate pointer) is on.
- **No settings button:** log out and back in once after installing or updating.

## Update

```sh
cd ~/.local/share/gnome-shell/extensions/big-cursor-finder@ali.local && git pull
```

Then log out and back in.

## Uninstall

```sh
gnome-extensions disable big-cursor-finder@ali.local
rm -rf ~/.local/share/gnome-shell/extensions/big-cursor-finder@ali.local
```
