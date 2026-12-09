import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

function clamp(val, min, max) {
    return Math.max(min, Math.min(max, val));
}

/**
 * macOS-style three-finger click-and-drag (text selection / item dragging).
 *
 * - On X11: sends real XTest button press/motion/release commands to
 *   `helper/gesture-bridge.py` (libXtst.so.6), because Mutter's X11 seat does
 *   not forward Clutter virtual pointer clicks to X11 client applications.
 * - On Wayland: uses Clutter's native virtual pointer device.
 */
export class PointerDragger {
    constructor(settings, backend) {
        this._settings = settings;
        this._backend = backend;
        this._virtualPointer = null;
        this._dragging = false;
        this._buttonPressed = false;
        this._ptrX = 0;
        this._ptrY = 0;
        this._lastSentX = -1;
        this._lastSentY = -1;
    }

    get isDragging() {
        return this._dragging;
    }

    tryBeginDrag() {
        if (!this._settings.get_boolean('enable-pointer-drag'))
            return false;

        if (Main.overview.visible || Main.sessionMode.isLocked)
            return false;

        const [px, py, mods] = global.get_pointer();

        // Do not interfere if physical left mouse button is already held down
        if ((mods & Clutter.ModifierType.BUTTON1_MASK) !== 0)
            return false;

        // Do not start pointer drag on the GNOME top panel
        if (Main.panel && Main.panel.visible) {
            const [panelX, panelY] = Main.panel.get_transformed_position();
            const [panelW, panelH] = Main.panel.get_transformed_size();
            if (px >= panelX && px <= panelX + panelW && py >= panelY && py <= panelY + panelH)
                return false;
        }

        // Optionally restrict to window content areas so empty desktop keeps 3-finger swipes
        if (this._settings.get_boolean('pointer-drag-only-in-window') && !this._hasWindowAt(px, py))
            return false;

        this._ptrX = px;
        this._ptrY = py;
        this._lastSentX = Math.round(px);
        this._lastSentY = Math.round(py);

        if (!this._pressPrimaryButton())
            return false;

        this._dragging = true;
        this._buttonPressed = true;
        return true;
    }

    updateDrag(dx, dy) {
        if (!this._dragging || !this._buttonPressed)
            return;

        const sensitivity = this._settings.get_double('pointer-drag-sensitivity');
        const stageW = global.stage.width;
        const stageH = global.stage.height;

        this._ptrX = clamp(this._ptrX + dx * sensitivity, 0, Math.max(stageW - 1, 0));
        this._ptrY = clamp(this._ptrY + dy * sensitivity, 0, Math.max(stageH - 1, 0));

        const targetX = Math.round(this._ptrX);
        const targetY = Math.round(this._ptrY);
        if (targetX === this._lastSentX && targetY === this._lastSentY)
            return;

        this._lastSentX = targetX;
        this._lastSentY = targetY;

        if (!this._movePointer(targetX, targetY))
            this.endDrag(true);
    }

    endDrag(_cancelled = false) {
        if (!this._dragging && !this._buttonPressed)
            return;

        this._dragging = false;

        if (this._buttonPressed) {
            this._buttonPressed = false;
            this._releasePrimaryButton();
        }
    }

    destroy() {
        this.endDrag(true);
        this._virtualPointer = null;
    }

    // ==================== Platform Injection Helpers ====================

    _pressPrimaryButton() {
        if (!this._backend.isWayland)
            return this._backend.sendCommand({ cmd: 'btn', b: 1, p: true });

        const vptr = this._getWaylandVirtualPointer();
        if (!vptr)
            return false;
        try {
            vptr.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
            return true;
        } catch (err) {
            console.error(`[TouchpadFlow] Wayland virtual pointer press failed: ${err}`);
            return false;
        }
    }

    _movePointer(x, y) {
        if (!this._backend.isWayland)
            return this._backend.sendCommand({ cmd: 'move', x, y });

        const vptr = this._getWaylandVirtualPointer();
        if (!vptr)
            return false;
        try {
            vptr.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
            return true;
        } catch (err) {
            console.error(`[TouchpadFlow] Wayland virtual pointer motion failed: ${err}`);
            return false;
        }
    }

    _releasePrimaryButton() {
        if (!this._backend.isWayland) {
            this._backend.sendCommand({ cmd: 'btn', b: 1, p: false });
            return;
        }

        const vptr = this._getWaylandVirtualPointer();
        if (!vptr)
            return;
        try {
            vptr.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        } catch (err) {
            console.error(`[TouchpadFlow] Wayland virtual pointer release failed: ${err}`);
        }
    }

    _getWaylandVirtualPointer() {
        if (!this._virtualPointer) {
            try {
                const seat = Clutter.get_default_backend().get_default_seat();
                this._virtualPointer = seat?.create_virtual_device(
                    Clutter.InputDeviceType.POINTER_DEVICE
                ) ?? null;
            } catch (err) {
                console.error(`[TouchpadFlow] Failed to create virtual pointer: ${err}`);
                this._virtualPointer = null;
            }
        }
        return this._virtualPointer;
    }

    _hasWindowAt(px, py) {
        const workspace = global.workspace_manager.get_active_workspace();
        if (!workspace)
            return false;

        const windows = workspace.list_windows();
        for (const win of windows) {
            if (!win || win.minimized || !win.showing_on_its_workspace())
                continue;
            const type = win.get_window_type();
            if (type === Meta.WindowType.DESKTOP || type === Meta.WindowType.DOCK)
                continue;
            const rect = win.get_frame_rect();
            if (px >= rect.x && px <= rect.x + rect.width &&
                py >= rect.y && py <= rect.y + rect.height) {
                return true;
            }
        }
        return false;
    }
}
