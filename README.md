# Big Cursor Finder

A GNOME Shell 46 extension: double-tap **Ctrl** to find your pointer with a
spotlight, neon rings collapsing onto the cursor, and a lock-on reticle.
The whole animation is rendered in a single GPU shader for smooth frames.

## Install

```sh
git clone https://github.com/AlyySync/big-cursor-finder.git \
  ~/.local/share/gnome-shell/extensions/big-cursor-finder@ali.local
gsettings set org.gnome.desktop.interface locate-pointer true
gnome-extensions enable big-cursor-finder@ali.local
```

Log out and back in (Wayland) to load it.
