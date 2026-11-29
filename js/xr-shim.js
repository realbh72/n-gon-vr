// n-gon XR shim
// Loaded before every other script. While an immersive WebXR session is running the
// browser stops (or throttles) window.requestAnimationFrame, and the game canvas needs
// a fixed size that has nothing to do with the browser window. This file:
//   1. routes window.requestAnimationFrame into a queue that js/xr.js drains from the
//      XR frame loop at a steady 60 game ticks per second
//   2. lets js/xr.js report a virtual window size, so the game lays itself out for the
//      VR screen instead of the 2D browser window
"use strict";
(function () {
    const nativeRAF = window.requestAnimationFrame.bind(window);
    const nativeCAF = window.cancelAnimationFrame.bind(window);

    const shim = {
        active: false, //true while js/xr.js is driving the frames
        viewWidth: 1600,
        viewHeight: 900,
        queue: [],
        seq: 0,
        nativeRAF,
        nativeCAF,
        //run every callback queued before this call, callbacks queued while running wait for the next tick
        runQueue(time) {
            const callbacks = shim.queue
            shim.queue = []
            for (let i = 0; i < callbacks.length; i++) {
                try {
                    callbacks[i].cb(time)
                } catch (error) {
                    setTimeout(() => { throw error }) //report it without breaking the XR frame
                }
            }
        },
        //start feeding frames from the headset, callbacks already waiting on the browser move over
        activate() {
            shim.active = true
            for (const entry of pendingNative.values()) {
                entry.done = true
                shim.queue.push({ id: ++shim.seq, cb: entry.cb })
            }
            pendingNative.clear()
        },
        //hand any waiting callbacks back to the browser when the session ends
        deactivate() {
            shim.active = false
            const callbacks = shim.queue
            shim.queue = []
            for (let i = 0; i < callbacks.length; i++) window.requestAnimationFrame(callbacks[i].cb)
        }
    }
    const pendingNative = new Map() //browser frame id → {cb, done}

    window.requestAnimationFrame = function (cb) {
        if (shim.active) {
            const id = ++shim.seq
            shim.queue.push({ id, cb })
            return -id //negative ids never collide with the browser's ids
        }
        const entry = { cb, done: false }
        const id = nativeRAF(time => {
            pendingNative.delete(id)
            if (entry.done) return //moved to the headset queue
            entry.done = true
            cb(time)
        })
        pendingNative.set(id, entry)
        return id
    }
    window.cancelAnimationFrame = function (id) {
        if (id < 0) {
            const index = shim.queue.findIndex(item => item.id === -id)
            if (index !== -1) shim.queue.splice(index, 1)
        } else {
            const entry = pendingNative.get(id)
            if (entry) entry.done = true
            pendingNative.delete(id)
            nativeCAF(id)
        }
    }

    //virtual window size, the game reads innerWidth/innerHeight for its layout and mouse look
    function overrideSize(name, getVirtual) {
        const descriptor = Object.getOwnPropertyDescriptor(window, name)
        const readNative = descriptor && descriptor.get ? () => descriptor.get.call(window) : (name === "innerWidth" ? () => document.documentElement.clientWidth : () => document.documentElement.clientHeight)
        try {
            Object.defineProperty(window, name, {
                configurable: true,
                enumerable: true,
                get() { return shim.active ? getVirtual() : readNative() },
                set(value) { } //some code writes these, ignore it like browsers do
            })
        } catch (error) {
            console.warn("n-gon XR: could not override " + name, error)
        }
    }
    overrideSize("innerWidth", () => shim.viewWidth)
    overrideSize("innerHeight", () => shim.viewHeight)

    window.ngonXRShim = shim
})();
