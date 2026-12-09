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
 * When a 3-finger gesture starts outside a window title bar, this controller
 * injects a primary mouse button press via Clutter's virtual pointer device,
 * moves the pointer smoothly with sub-pixel accumulation, and always releases
 * the button cleanly when the gesture ends or the extension is disabled.
 */
export class PointerDragger {
    constructor(settings) {
        this._settings = settings;
        this._virtualPointer = null;
        this._dragging = false;
        this._buttonPressed = false;
        this._ptrX = 0;
        this._ptrY = 0;
    }

    get isDragging() {
        return this._dragging;
    }

    /**
     * Try to begin a 3-finger left-button drag (e.g., text selection) at the
     * current pointer position.
     * Returns true if drag mode is now active.
     */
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

        const vptr = this._getVirtualPointer();
        if (!vptr)
            return false;

        this._ptrX = px;
        this._ptrY = py;
        this._dragging = true;

        try {
            const now = GLib.get_monotonic_time();
            vptr.notify_button(now, Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
            this._buttonPressed = true;
            return true;
        } catch (err) {
            console.error(`[TouchpadFlow] Virtual pointer press failed: ${err}`);
            this._dragging = false;
            this._buttonPressed = false;
            return false;
        }
    }

    updateDrag(dx, dy) {
        if (!this._dragging || !this._buttonPressed)
            return;

        const vptr = this._getVirtualPointer();
        if (!vptr) {
            this.endDrag(true);
            return;
        }

        const sensitivity = this._settings.get_double('pointer-drag-sensitivity');
        const stageW = global.stage.width;
        const stageH = global.stage.height;

        this._ptrX = clamp(this._ptrX + dx * sensitivity, 0, Math.max(stageW - 1, 0));
        this._ptrY = clamp(this._ptrY + dy * sensitivity, 0, Math.max(stageH - 1, 0));

        try {
            const now = GLib.get_monotonic_time();
            vptr.notify_absolute_motion(now, this._ptrX, this._ptrY);
        } catch (err) {
            console.error(`[TouchpadFlow] Virtual pointer motion failed: ${err}`);
            this.endDrag(true);
        }
    }

    endDrag(_cancelled = false) {
        if (!this._dragging && !this._buttonPressed)
            return;

        this._dragging = false;

        if (this._buttonPressed) {
            this._buttonPressed = false;
            try {
                const vptr = this._getVirtualPointer();
                const now = GLib.get_monotonic_time();
                vptr?.notify_button(now, Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
            } catch (err) {
                console.error(`[TouchpadFlow] Virtual pointer release failed: ${err}`);
            }
        }
    }

    destroy() {
        this.endDrag(true);
        this._virtualPointer = null;
    }

    // ==================== Internal Helpers ====================

    _getVirtualPointer() {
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
