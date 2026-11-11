import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

// Keep in the same order as STYLES in extension.js
const DESIGNS = [
    ['neon', 'Neon Lock-on (default)'],
    ['sonar', 'Radar Sonar'],
    ['sniper', 'Sniper HUD'],
    ['hexagon', 'Golden Hexagon'],
    ['supernova', 'Supernova'],
    ['spotlight', 'Presenter Spotlight'],
    ['pulse', 'Neon Pulse'],
    ['box', 'Neon Box'],
    ['arrows', 'Neon Arrows'],
    ['highlighter', 'Highlighter Circle'],
    ['ripple', 'Click Ripple'],
    ['kamehameha', 'Kamehameha (fighter + energy beam)'],
    ['cycle', 'Cycle through all designs'],
];

export default class BigCursorFinderPrefs extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const page = new Adw.PreferencesPage();
        const group = new Adw.PreferencesGroup({
            title: 'Cursor finder',
            description: 'Double-tap Ctrl to play the animation. Changes apply on the next double-tap.',
        });
        page.add(group);

        const combo = new Adw.ComboRow({
            title: 'Design',
            model: Gtk.StringList.new(DESIGNS.map(d => d[1])),
        });
        const current = DESIGNS.findIndex(d => d[0] === settings.get_string('design'));
        combo.selected = Math.max(0, current);
        combo.connect('notify::selected', () =>
            settings.set_string('design', DESIGNS[combo.selected][0]));
        group.add(combo);

        const nameRow = new Adw.SwitchRow({
            title: 'Show design name',
            subtitle: 'Label next to the cursor, handy while trying designs',
        });
        settings.bind('show-name', nameRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        group.add(nameRow);

        window.add(page);
    }
}
