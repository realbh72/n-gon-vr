// n-gon XR
// Plays the normal 2D game on a curved screen inside an immersive WebXR session.
// Tuned for Meta Quest 3: hand tracking (pinch, pinch drag joystick, poke menus, wrist menu)
// and Touch controllers. The game itself is untouched, this file feeds it keyboard and mouse
// events and draws its canvas, HUD and menus in 3D. See js/xr-shim.js for the frame loop.
"use strict";
const ngonXR = (() => {
    const shim = window.ngonXRShim
    const TICK_MS = 1000 / 60 //the game is built around 60 ticks per second

    //**********************************************************************
    // settings
    //**********************************************************************
    const defaults = {
        refreshRate: 90, //72, 90 or 120 when the headset supports it
        distance: 2.0, //metres from your head to the middle of the screen
        width: 2.4, //screen width in metres
        height: 0, //screen height offset in metres
        curved: true,
        resolution: "1600x900",
        leftHanded: false,
        aimSmoothing: 1, //0 off, 1 low, 2 high
        showAimRay: true,
        showHands: true,
    }
    const settings = Object.assign({}, defaults)
    try {
        Object.assign(settings, JSON.parse(localStorage.getItem("ngonXRSettings") || "{}"))
    } catch (error) { }
    function saveSettings() {
        try { localStorage.setItem("ngonXRSettings", JSON.stringify(settings)) } catch (error) { }
    }
    const resolutions = ["1280x720", "1600x900", "1920x1080"]
    function viewSize() {
        const [w, h] = settings.resolution.split("x").map(Number)
        return { w: w || 1600, h: h || 900 }
    }

    //**********************************************************************
    // math, column major 4x4 matrices like WebXR uses
    //**********************************************************************
    const M4 = {
        ident() { const m = new Float32Array(16); m[0] = m[5] = m[10] = m[15] = 1; return m },
        mul(a, b) {
            const o = new Float32Array(16)
            for (let c = 0; c < 4; c++) {
                const b0 = b[c * 4], b1 = b[c * 4 + 1], b2 = b[c * 4 + 2], b3 = b[c * 4 + 3]
                o[c * 4] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3
                o[c * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3
                o[c * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3
                o[c * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3
            }
            return o
        },
        inv(m) {
            const o = new Float32Array(16)
            const a00 = m[0], a01 = m[1], a02 = m[2], a03 = m[3], a10 = m[4], a11 = m[5], a12 = m[6], a13 = m[7]
            const a20 = m[8], a21 = m[9], a22 = m[10], a23 = m[11], a30 = m[12], a31 = m[13], a32 = m[14], a33 = m[15]
            const b00 = a00 * a11 - a01 * a10, b01 = a00 * a12 - a02 * a10, b02 = a00 * a13 - a03 * a10
            const b03 = a01 * a12 - a02 * a11, b04 = a01 * a13 - a03 * a11, b05 = a02 * a13 - a03 * a12
            const b06 = a20 * a31 - a21 * a30, b07 = a20 * a32 - a22 * a30, b08 = a20 * a33 - a23 * a30
            const b09 = a21 * a32 - a22 * a31, b10 = a21 * a33 - a23 * a31, b11 = a22 * a33 - a23 * a32
            let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06
            if (!det) return M4.ident()
            det = 1 / det
            o[0] = (a11 * b11 - a12 * b10 + a13 * b09) * det
            o[1] = (a02 * b10 - a01 * b11 - a03 * b09) * det
            o[2] = (a31 * b05 - a32 * b04 + a33 * b03) * det
            o[3] = (a22 * b04 - a21 * b05 - a23 * b03) * det
            o[4] = (a12 * b08 - a10 * b11 - a13 * b07) * det
            o[5] = (a00 * b11 - a02 * b08 + a03 * b07) * det
            o[6] = (a32 * b02 - a30 * b05 - a33 * b01) * det
            o[7] = (a20 * b05 - a22 * b02 + a23 * b01) * det
            o[8] = (a10 * b10 - a11 * b08 + a13 * b06) * det
            o[9] = (a01 * b08 - a00 * b10 - a03 * b06) * det
            o[10] = (a30 * b04 - a31 * b02 + a33 * b00) * det
            o[11] = (a21 * b02 - a20 * b04 - a23 * b00) * det
            o[12] = (a11 * b07 - a10 * b09 - a12 * b06) * det
            o[13] = (a00 * b09 - a01 * b07 + a02 * b06) * det
            o[14] = (a31 * b01 - a30 * b03 - a32 * b00) * det
            o[15] = (a20 * b03 - a21 * b01 + a22 * b00) * det
            return o
        },
        translate(x, y, z) { const m = M4.ident(); m[12] = x; m[13] = y; m[14] = z; return m },
        scale(x, y, z) { const m = M4.ident(); m[0] = x; m[5] = y; m[10] = z; return m },
        rotY(a) { const m = M4.ident(), c = Math.cos(a), s = Math.sin(a); m[0] = c; m[2] = -s; m[8] = s; m[10] = c; return m },
        rotX(a) { const m = M4.ident(), c = Math.cos(a), s = Math.sin(a); m[5] = c; m[6] = s; m[9] = -s; m[10] = c; return m },
        fromBasis(x, y, z, p) { //columns are the axes and the position
            return new Float32Array([x[0], x[1], x[2], 0, y[0], y[1], y[2], 0, z[0], z[1], z[2], 0, p[0], p[1], p[2], 1])
        },
        point(m, v) { return [m[0] * v[0] + m[4] * v[1] + m[8] * v[2] + m[12], m[1] * v[0] + m[5] * v[1] + m[9] * v[2] + m[13], m[2] * v[0] + m[6] * v[1] + m[10] * v[2] + m[14]] },
        dir(m, v) { return [m[0] * v[0] + m[4] * v[1] + m[8] * v[2], m[1] * v[0] + m[5] * v[1] + m[9] * v[2], m[2] * v[0] + m[6] * v[1] + m[10] * v[2]] },
    }
    const V3 = {
        sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
        add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
        scale: (a, s) => [a[0] * s, a[1] * s, a[2] * s],
        dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
        cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
        len: a => Math.hypot(a[0], a[1], a[2]),
        norm(a) { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l] },
        dist: (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]),
        lerp: (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t],
    }
    function rayFromPose(pose) { //WebXR target rays point down -z
        const m = pose.transform.matrix
        return { o: [m[12], m[13], m[14]], d: V3.norm([-m[8], -m[9], -m[10]]) }
    }

    //one euro filter, smooths shaky aim without adding lag to fast moves
    class OneEuro {
        constructor(minCutoff, beta) { this.minCutoff = minCutoff; this.beta = beta; this.x = null; this.dx = 0 }
        alpha(cutoff, dt) { const tau = 1 / (2 * Math.PI * cutoff); return 1 / (1 + tau / dt) }
        filter(value, dt) {
            if (this.x === null || dt <= 0) { this.x = value; this.dx = 0; return value }
            const rawDx = (value - this.x) / dt
            this.dx += this.alpha(1, dt) * (rawDx - this.dx)
            const cutoff = this.minCutoff + this.beta * Math.abs(this.dx)
            this.x += this.alpha(cutoff, dt) * (value - this.x)
            return this.x
        }
        reset() { this.x = null }
    }

    //**********************************************************************
    // WebGL
    //**********************************************************************
    let gl = null
    let glCanvas = null
    const programs = {}
    const meshes = {}

    function compile(vsSource, fsSource) {
        const make = (type, source) => {
            const shader = gl.createShader(type)
            gl.shaderSource(shader, source)
            gl.compileShader(shader)
            if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader))
            return shader
        }
        const program = gl.createProgram()
        gl.attachShader(program, make(gl.VERTEX_SHADER, vsSource))
        gl.attachShader(program, make(gl.FRAGMENT_SHADER, fsSource))
        gl.linkProgram(program)
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program))
        const uniforms = {}
        const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS)
        for (let i = 0; i < count; i++) {
            const info = gl.getActiveUniform(program, i)
            uniforms[info.name] = gl.getUniformLocation(program, info.name)
        }
        return { program, uniforms }
    }

    function initGL() {
        glCanvas = document.createElement("canvas")
        gl = glCanvas.getContext("webgl2", { xrCompatible: true, antialias: false, alpha: true, depth: true, powerPreference: "high-performance" })
        if (!gl) throw new Error("WebGL2 is not available")

        //textured surfaces: the game screen and every panel
        programs.tex = compile(`#version 300 es
            layout(location=0) in vec3 aPos;
            layout(location=1) in vec2 aUV;
            uniform mat4 uMVP;
            uniform vec2 uUVScale;
            out vec2 vUV;
            void main() { vUV = aUV * uUVScale; gl_Position = uMVP * vec4(aPos, 1.0); }`,
            `#version 300 es
            precision mediump float;
            in vec2 vUV;
            uniform sampler2D uTex;
            uniform vec4 uBg;   //composited under the texture, alpha 0 means keep the texture alpha
            uniform vec4 uOv1;  //full screen overlays copied from the game's html (fade out, damage flash)
            uniform vec4 uOv2;
            uniform float uAlpha;
            out vec4 outColor;
            void main() {
                vec4 c = texture(uTex, vUV);
                if (uBg.a > 0.0) { c.rgb = mix(uBg.rgb, c.rgb, c.a); c.a = 1.0; }
                c.rgb = mix(c.rgb, uOv1.rgb, uOv1.a);
                c.rgb = mix(c.rgb, uOv2.rgb, uOv2.a);
                outColor = vec4(c.rgb, c.a * uAlpha);
            }`)

        //instanced solid shapes: hand joints, bones, rays, cursors
        programs.solid = compile(`#version 300 es
            layout(location=0) in vec3 aPos;
            layout(location=1) in vec3 aNormal;
            layout(location=2) in vec4 aM0;
            layout(location=3) in vec4 aM1;
            layout(location=4) in vec4 aM2;
            layout(location=5) in vec4 aM3;
            layout(location=6) in vec4 aColor;
            uniform mat4 uVP;
            out vec4 vColor;
            out vec3 vNormal;
            void main() {
                mat4 m = mat4(aM0, aM1, aM2, aM3);
                vNormal = normalize(mat3(m) * aNormal);
                vColor = aColor;
                gl_Position = uVP * m * vec4(aPos, 1.0);
            }`,
            `#version 300 es
            precision mediump float;
            in vec4 vColor;
            in vec3 vNormal;
            out vec4 outColor;
            void main() {
                float light = 0.6 + 0.4 * max(dot(normalize(vNormal), normalize(vec3(0.3, 1.0, 0.5))), 0.0);
                outColor = vec4(vColor.rgb * light, vColor.a);
            }`)

        //the floor grid in VR mode
        programs.floor = compile(`#version 300 es
            layout(location=0) in vec3 aPos;
            uniform mat4 uVP;
            out vec3 vWorld;
            void main() { vWorld = aPos; gl_Position = uVP * vec4(aPos, 1.0); }`,
            `#version 300 es
            precision mediump float;
            in vec3 vWorld;
            uniform vec3 uCenter;
            out vec4 outColor;
            void main() {
                vec2 g = abs(fract(vWorld.xz - 0.5) - 0.5) / fwidth(vWorld.xz);
                float line = 1.0 - min(min(g.x, g.y), 1.0);
                float fade = 1.0 - smoothstep(2.0, 14.0, distance(vWorld.xz, uCenter.xz));
                vec3 base = vec3(0.07, 0.08, 0.1);
                outColor = vec4(mix(base, vec3(0.32, 0.4, 0.46), line * fade), 1.0);
            }`)

        meshes.quad = makeTexMesh([-0.5, 0.5, 0, 0, 0, 0.5, 0.5, 0, 1, 0, 0.5, -0.5, 0, 1, 1, -0.5, -0.5, 0, 0, 1], [0, 3, 1, 1, 3, 2])
        meshes.sphere = makeSolidMesh(sphereGeometry(10, 14))
        meshes.cylinder = makeSolidMesh(cylinderGeometry(10))
        meshes.floor = (() => {
            const vao = gl.createVertexArray()
            gl.bindVertexArray(vao)
            const s = 30
            const buffer = gl.createBuffer()
            gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
            gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-s, 0, -s, s, 0, -s, s, 0, s, -s, 0, -s, s, 0, s, -s, 0, s]), gl.STATIC_DRAW)
            gl.enableVertexAttribArray(0)
            gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0)
            gl.bindVertexArray(null)
            return { vao, count: 6 }
        })()
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
    }

    function makeTexMesh(vertices, indices) { //vertices are x, y, z, u, v
        const vao = gl.createVertexArray()
        gl.bindVertexArray(vao)
        const vbo = gl.createBuffer()
        gl.bindBuffer(gl.ARRAY_BUFFER, vbo)
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(vertices), gl.STATIC_DRAW)
        gl.enableVertexAttribArray(0)
        gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 20, 0)
        gl.enableVertexAttribArray(1)
        gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 20, 12)
        const ibo = gl.createBuffer()
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo)
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(indices), gl.STATIC_DRAW)
        gl.bindVertexArray(null)
        return { vao, vbo, ibo, count: indices.length }
    }
    function deleteTexMesh(mesh) {
        if (!mesh) return
        gl.deleteVertexArray(mesh.vao)
        gl.deleteBuffer(mesh.vbo)
        gl.deleteBuffer(mesh.ibo)
    }

    const INSTANCE_FLOATS = 20 //mat4 + rgba
    const MAX_INSTANCES = 512
    function makeSolidMesh({ positions, normals, indices }) {
        const vao = gl.createVertexArray()
        gl.bindVertexArray(vao)
        const data = []
        for (let i = 0; i < positions.length / 3; i++) data.push(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2], normals[i * 3], normals[i * 3 + 1], normals[i * 3 + 2])
        const vbo = gl.createBuffer()
        gl.bindBuffer(gl.ARRAY_BUFFER, vbo)
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW)
        gl.enableVertexAttribArray(0)
        gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0)
        gl.enableVertexAttribArray(1)
        gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12)
        const instanceBuffer = gl.createBuffer()
        gl.bindBuffer(gl.ARRAY_BUFFER, instanceBuffer)
        gl.bufferData(gl.ARRAY_BUFFER, MAX_INSTANCES * INSTANCE_FLOATS * 4, gl.DYNAMIC_DRAW)
        for (let i = 0; i < 5; i++) {
            gl.enableVertexAttribArray(2 + i)
            gl.vertexAttribPointer(2 + i, 4, gl.FLOAT, false, INSTANCE_FLOATS * 4, i * 16)
            gl.vertexAttribDivisor(2 + i, 1)
        }
        const ibo = gl.createBuffer()
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo)
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(indices), gl.STATIC_DRAW)
        gl.bindVertexArray(null)
        return { vao, instanceBuffer, count: indices.length, data: new Float32Array(MAX_INSTANCES * INSTANCE_FLOATS), n: 0 }
    }
    function sphereGeometry(rings, segments) {
        const positions = [], normals = [], indices = []
        for (let r = 0; r <= rings; r++) {
            const phi = Math.PI * r / rings
            for (let s = 0; s <= segments; s++) {
                const theta = 2 * Math.PI * s / segments
                const x = Math.sin(phi) * Math.cos(theta), y = Math.cos(phi), z = Math.sin(phi) * Math.sin(theta)
                positions.push(x, y, z)
                normals.push(x, y, z)
            }
        }
        for (let r = 0; r < rings; r++) {
            for (let s = 0; s < segments; s++) {
                const a = r * (segments + 1) + s, b = a + segments + 1
                indices.push(a, b, a + 1, b, b + 1, a + 1)
            }
        }
        return { positions, normals, indices }
    }
    function cylinderGeometry(segments) { //radius 1, y from 0 to 1
        const positions = [], normals = [], indices = []
        for (let s = 0; s <= segments; s++) {
            const theta = 2 * Math.PI * s / segments
            const x = Math.cos(theta), z = Math.sin(theta)
            positions.push(x, 0, z, x, 1, z)
            normals.push(x, 0, z, x, 0, z)
        }
        for (let s = 0; s < segments; s++) {
            const a = s * 2
            indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2)
        }
        return { positions, normals, indices }
    }

    //collect solid shapes during a frame, drawn with one instanced call per mesh
    function pushInstance(mesh, m, color) {
        if (mesh.n >= MAX_INSTANCES) return
        const o = mesh.n * INSTANCE_FLOATS
        mesh.data.set(m, o)
        mesh.data[o + 16] = color[0]
        mesh.data[o + 17] = color[1]
        mesh.data[o + 18] = color[2]
        mesh.data[o + 19] = color[3] === undefined ? 1 : color[3]
        mesh.n++
    }
    function addSphere(p, r, color) {
        pushInstance(meshes.sphere, [r, 0, 0, 0, 0, r, 0, 0, 0, 0, r, 0, p[0], p[1], p[2], 1], color)
    }
    function addSegment(a, b, r, color) {
        const d = V3.sub(b, a)
        const length = V3.len(d)
        if (length < 1e-5) return
        const y = V3.scale(d, 1 / length)
        const helper = Math.abs(y[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]
        const x = V3.norm(V3.cross(y, helper))
        const z = V3.cross(x, y)
        pushInstance(meshes.cylinder, [x[0] * r, x[1] * r, x[2] * r, 0, d[0], d[1], d[2], 0, z[0] * r, z[1] * r, z[2] * r, 0, a[0], a[1], a[2], 1], color)
    }

    function createTexture() {
        const texture = gl.createTexture()
        gl.bindTexture(gl.TEXTURE_2D, texture)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
        return { texture, width: 0, height: 0 }
    }
    function uploadCanvas(tex, source) { //reallocates only when the size changes
        gl.bindTexture(gl.TEXTURE_2D, tex.texture)
        if (tex.width !== source.width || tex.height !== source.height) {
            tex.width = source.width
            tex.height = source.height
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source)
        } else {
            gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, source)
        }
    }

    //**********************************************************************
    // the game screen, a curved slice of a cylinder centred on your head
    //**********************************************************************
    const screen = {
        frame: M4.ident(), //world from screen space, origin at your head when you recentered, looking down -z
        frameInv: M4.ident(),
        mesh: null,
        texture: null,
        radius: 2, angle: 1, width: 2.4, height: 1.35,
        build() {
            const { w, h } = viewSize()
            screen.radius = settings.distance
            screen.width = settings.width
            screen.height = settings.width * h / w
            screen.angle = screen.width / screen.radius
            deleteTexMesh(screen.mesh)
            const vertices = [], indices = []
            const columns = settings.curved ? 48 : 1
            for (let i = 0; i <= columns; i++) {
                const u = i / columns
                let x, z
                if (settings.curved) {
                    const a = (u - 0.5) * screen.angle
                    x = screen.radius * Math.sin(a)
                    z = -screen.radius * Math.cos(a)
                } else {
                    x = (u - 0.5) * screen.width
                    z = -screen.radius
                }
                vertices.push(x, screen.height / 2 + settings.height, z, u, 0)
                vertices.push(x, -screen.height / 2 + settings.height, z, u, 1)
                if (i < columns) {
                    const a = i * 2
                    indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2)
                }
            }
            screen.mesh = makeTexMesh(vertices, indices)
            layoutPanels()
        },
        //ray in world space → {u, v, t, point}, u and v can be outside 0 to 1
        hit(o, d) {
            const lo = M4.point(screen.frameInv, o)
            const ld = M4.dir(screen.frameInv, d)
            let t, u
            if (settings.curved) { //x² + z² = r², the ray starts inside so take the far root
                const a = ld[0] * ld[0] + ld[2] * ld[2]
                if (a < 1e-8) return null
                const b = 2 * (lo[0] * ld[0] + lo[2] * ld[2])
                const c = lo[0] * lo[0] + lo[2] * lo[2] - screen.radius * screen.radius
                const disc = b * b - 4 * a * c
                if (disc < 0) return null
                t = (-b + Math.sqrt(disc)) / (2 * a)
                if (t <= 0) return null
                const px = lo[0] + ld[0] * t, pz = lo[2] + ld[2] * t
                if (pz > 0) return null //behind you
                u = Math.atan2(px, -pz) / screen.angle + 0.5
            } else {
                if (ld[2] > -1e-6) return null
                t = (-screen.radius - lo[2]) / ld[2]
                if (t <= 0) return null
                u = (lo[0] + ld[0] * t) / screen.width + 0.5
            }
            const py = lo[1] + ld[1] * t - settings.height
            const v = 0.5 - py / screen.height
            return { u, v, t, point: V3.add(o, V3.scale(d, t)) }
        },
        //screen space position of a point on the cylinder
        surface(angle, y, radius = screen.radius) {
            return [radius * Math.sin(angle), y, -radius * Math.cos(angle)]
        }
    }

    //**********************************************************************
    // panels: canvases drawn in 3D that you can poke or point at
    //**********************************************************************
    class Panel {
        constructor(pixelWidth, pixelHeight, worldWidth) {
            this.canvas = document.createElement("canvas")
            this.canvas.width = pixelWidth
            this.canvas.height = pixelHeight
            this.ctx = this.canvas.getContext("2d")
            this.worldWidth = worldWidth
            this.worldHeight = worldWidth * pixelHeight / pixelWidth
            this.matrix = M4.ident()
            this.inv = M4.ident()
            this.visible = false
            this.buttons = []
            this.hover = null
            this.signature = ""
            this.texture = null
            this.dirty = true
            this.alpha = 1
            this.openedAt = 0
            this.crop = 1 //fraction of the canvas height in use, measured from the top
        }
        setPose(m) { this.matrix = m; this.inv = M4.inv(m) }
        //world point → panel pixels and the distance in front of the panel
        local(p) {
            const l = M4.point(this.inv, p)
            const y = (0.5 - l[1] / this.worldHeight) * this.canvas.height
            return { x: (l[0] / this.worldWidth + 0.5) * this.canvas.width, y, z: l[2], inside: Math.abs(l[0]) <= this.worldWidth / 2 && y >= 0 && y <= this.crop * this.canvas.height }
        }
        hitRay(o, d) {
            const lo = M4.point(this.inv, o), ld = M4.dir(this.inv, d)
            if (ld[2] >= -1e-6 || lo[2] <= 0) return null //only from the front
            const t = -lo[2] / ld[2]
            const x = lo[0] + ld[0] * t, y = lo[1] + ld[1] * t
            const py = (0.5 - y / this.worldHeight) * this.canvas.height
            if (Math.abs(x) > this.worldWidth / 2 || py < 0 || py > this.crop * this.canvas.height) return null
            return { t, x: (x / this.worldWidth + 0.5) * this.canvas.width, y: py, point: V3.add(o, V3.scale(d, t)) }
        }
        buttonAt(x, y) {
            for (const button of this.buttons) {
                if (!button.disabled && x >= button.x && x <= button.x + button.w && y >= button.y && y <= button.y + button.h) return button
            }
            return null
        }
        upload() {
            if (!this.texture) this.texture = createTexture()
            uploadCanvas(this.texture, this.canvas)
            this.dirty = false
        }
        drawMatrix() { //the top edge stays put when the panel is cropped
            return M4.mul(this.matrix, M4.mul(M4.translate(0, (1 - this.crop) * this.worldHeight / 2, 0), M4.scale(this.worldWidth, this.worldHeight * this.crop, 1)))
        }
    }

    let menuPanel, wristPanel, hudLeft, hudRight
    function createPanels() {
        menuPanel = new Panel(1200, 900, 0.68)
        wristPanel = new Panel(512, 360, 0.13)
        hudLeft = new Panel(560, 1000, 0.5)
        hudRight = new Panel(460, 1000, 0.41)
    }
    function layoutPanels() { //menu in arm's reach for poking, HUDs beside the screen
        if (!menuPanel) return
        menuPanel.setPose(M4.mul(screen.frame, M4.mul(M4.translate(0, -0.1, -0.52), M4.rotX(-0.38))))
        const gap = 0.05 / screen.radius
        const hudScale = Math.min(1, screen.height / 1.35)
        for (const [panel, side] of [[hudLeft, -1], [hudRight, 1]]) {
            panel.worldWidth = (panel === hudLeft ? 0.5 : 0.41) * hudScale
            panel.worldHeight = panel.worldWidth * panel.canvas.height / panel.canvas.width
            const radius = screen.radius - 0.04
            let angle, x, z, yaw
            if (settings.curved) {
                angle = side * (screen.angle / 2 + gap + panel.worldWidth / 2 / radius)
                    ;[x, , z] = screen.surface(angle, 0, radius)
                yaw = -angle + side * 0.12 //turned a little more toward you
            } else {
                x = side * (screen.width / 2 + 0.05 + panel.worldWidth / 2)
                z = -screen.radius + 0.04
                yaw = -side * 0.35
            }
            const y = settings.height + screen.height / 2 - panel.worldHeight / 2
            panel.setPose(M4.mul(screen.frame, M4.mul(M4.translate(x, y, z), M4.rotY(yaw))))
        }
    }

    //canvas text helpers
    function roundRect(ctx, x, y, w, h, r) {
        ctx.beginPath()
        ctx.moveTo(x + r, y)
        ctx.arcTo(x + w, y, x + w, y + h, r)
        ctx.arcTo(x + w, y + h, x, y + h, r)
        ctx.arcTo(x, y + h, x, y, r)
        ctx.arcTo(x, y, x + w, y, r)
        ctx.closePath()
    }
    function wrap(ctx, text, maxWidth) {
        const lines = []
        for (const paragraph of String(text).split("\n")) {
            const words = paragraph.split(/\s+/).filter(Boolean)
            let line = ""
            for (const word of words) {
                const test = line ? line + " " + word : word
                if (ctx.measureText(test).width > maxWidth && line) {
                    lines.push(line)
                    line = word
                } else {
                    line = test
                }
            }
            lines.push(line)
        }
        return lines
    }
    const scratch = document.createElement("template")
    function htmlToText(html) { //keeps line breaks, template parsing never runs scripts or loads images
        scratch.innerHTML = String(html || "").replace(/<br\s*\/?>/gi, "\n").replace(/<\/(div|p|tr|li)>/gi, "\n")
        return scratch.content.textContent.replace(/ /g, " ").replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim()
    }

    //draw a menu: {title, text, items: [...]}
    //an item is a button {id, label, sub, onPress, accent, disabled, big, checkable, checked},
    //a read only card {id, label, sub, info: true} or a paragraph {id, kind: "text", text}
    function drawMenu(panel, spec) {
        const ctx = panel.ctx, W = panel.canvas.width, H = panel.canvas.height
        ctx.clearRect(0, 0, W, H)
        ctx.textBaseline = "top"
        ctx.textAlign = "left"
        ctx.fillStyle = "#e9f1f5"
        ctx.font = "bold 46px Arial"
        ctx.fillText(spec.title || "", 40, 30)
        let y = 96
        if (spec.text) {
            ctx.font = "25px Arial"
            ctx.fillStyle = "#a9bac4"
            const lines = wrap(ctx, spec.text, W - 80).slice(0, spec.textLines || 8)
            for (const line of lines) {
                ctx.fillText(line, 40, y)
                y += 31
            }
            y += 14
        }
        //lay out every item, then split into pages
        const pad = 40, bottom = H - 30, navHeight = 78
        const placed = []
        let x = pad, rowHeight = 0, page = 0
        const startY = y
        const labelOf = item => (item.checked && !item.checkable ? "✓ " : "") + item.label
        const BOX = 40 //room for a checkbox in front of a checkable label
        const drawBox = (bx, cy, item) => {
            roundRect(ctx, bx, cy - 13, 26, 26, 5)
            ctx.lineWidth = 3
            ctx.strokeStyle = item.disabled ? "#777" : "#e9f1f5"
            if (item.checked) { ctx.fillStyle = item.disabled ? "#777" : "#8ff0b6"; ctx.fill() }
            ctx.stroke()
            if (item.checked) {
                ctx.beginPath()
                ctx.moveTo(bx + 6, cy)
                ctx.lineTo(bx + 11, cy + 6)
                ctx.lineTo(bx + 20, cy - 6)
                ctx.lineWidth = 4
                ctx.strokeStyle = "#0e2a1a"
                ctx.stroke()
            }
        }
        for (const item of spec.items) {
            if (item.kind === "text") { //a paragraph, split into lines so a long one can run over several pages
                ctx.font = "25px Arial"
                if (x !== pad) { x = pad; y += rowHeight + 14; rowHeight = 0 }
                for (const line of wrap(ctx, item.text, W - 2 * pad)) {
                    if (y + 31 > bottom - navHeight) { page++; y = startY }
                    placed.push({ item, line, x: pad, y, w: W - 2 * pad, h: 31, page })
                    y += 31
                }
                y += 10
                continue
            }
            let w, h, lines = null
            if (item.sub || item.info) {
                ctx.font = "24px Arial"
                lines = item.sub ? wrap(ctx, item.sub, W - 2 * pad - 40).slice(0, item.subLines || 4) : []
                w = W - 2 * pad
                h = 64 + lines.length * 29
            } else {
                ctx.font = item.big ? "bold 40px Arial" : "bold 30px Arial"
                w = Math.min(W - 2 * pad, Math.max(item.big ? 300 : 150, ctx.measureText(labelOf(item)).width + 56 + (item.checkable ? BOX : 0)))
                h = item.big ? 92 : 74
            }
            if (x + w > W - pad + 1) { x = pad; y += rowHeight + 14; rowHeight = 0 } //next row
            if (y + h > bottom - navHeight) { page++; x = pad; y = startY; rowHeight = 0 } //next page
            placed.push({ item, x, y, w, h, lines, page })
            if (lines) { y += h + 14; rowHeight = 0; x = pad } else { x += w + 14; rowHeight = Math.max(rowHeight, h) }
        }
        const pages = placed.length ? placed[placed.length - 1].page + 1 : 1
        spec.page = Math.min(spec.page || 0, pages - 1)
        panel.buttons = []
        let used = startY
        for (const p of placed) {
            if (p.page !== spec.page) continue
            const { item } = p
            used = Math.max(used, p.y + p.h)
            if (p.line !== undefined) {
                ctx.font = "25px Arial"
                ctx.fillStyle = "#c4d3db"
                ctx.fillText(p.line, p.x, p.y + 3)
                continue
            }
            const isHover = !item.info && panel.hover === item.id && !item.disabled
            roundRect(ctx, p.x, p.y, p.w, p.h, 16)
            ctx.fillStyle = item.info ? "rgba(28,34,44,0.95)" : item.disabled ? "rgba(60,64,70,0.6)" : isHover ? "rgba(70,150,190,0.95)" : item.checked ? "rgba(34,118,74,0.95)" : item.accent || "rgba(42,52,66,0.95)"
            ctx.fill()
            if (isHover || (item.checked && !item.disabled)) {
                ctx.lineWidth = 4
                ctx.strokeStyle = isHover ? "#bfefff" : "#8ff0b6"
                ctx.stroke()
            }
            ctx.fillStyle = item.disabled ? "#888" : "#f2f7fa"
            if (p.lines) {
                ctx.font = "bold 30px Arial"
                const box = item.checkable ? BOX : 0
                if (box) drawBox(p.x + 20, p.y + 31, item)
                ctx.fillStyle = item.disabled ? "#888" : "#f2f7fa"
                ctx.fillText(labelOf(item), p.x + 20 + box, p.y + 16, p.w - 40 - box)
                ctx.font = "24px Arial"
                ctx.fillStyle = item.disabled ? "#777" : "#c4d3db"
                p.lines.forEach((line, i) => ctx.fillText(line, p.x + 20, p.y + 58 + i * 29))
            } else {
                ctx.font = item.big ? "bold 40px Arial" : "bold 30px Arial"
                const box = item.checkable ? BOX : 0
                const textWidth = Math.min(ctx.measureText(labelOf(item)).width, p.w - 24 - box)
                const left = p.x + (p.w - textWidth - box) / 2
                if (box) drawBox(left, p.y + p.h / 2, item)
                ctx.fillStyle = item.disabled ? "#888" : "#f2f7fa"
                ctx.fillText(labelOf(item), left + box, p.y + (p.h - (item.big ? 40 : 30)) / 2 + 2, p.w - 24 - box)
            }
            if (!item.info) panel.buttons.push({ id: item.id, x: p.x, y: p.y, w: p.w, h: p.h, onPress: item.onPress, disabled: item.disabled })
        }
        if (pages > 1) {
            const navY = bottom - navHeight + 10
            const prev = { id: "nav-prev", x: pad, y: navY, w: 200, h: 62, onPress: () => { spec.page = Math.max(0, spec.page - 1) }, disabled: spec.page === 0 }
            const next = { id: "nav-next", x: W - pad - 200, y: navY, w: 200, h: 62, onPress: () => { spec.page = Math.min(pages - 1, spec.page + 1) }, disabled: spec.page === pages - 1 }
            for (const [button, label] of [[prev, "◀ back"], [next, "more ▶"]]) {
                roundRect(ctx, button.x, button.y, button.w, button.h, 14)
                ctx.fillStyle = button.disabled ? "rgba(50,54,60,0.6)" : panel.hover === button.id ? "rgba(70,150,190,0.95)" : "rgba(42,52,66,0.95)"
                ctx.fill()
                ctx.fillStyle = button.disabled ? "#777" : "#f2f7fa"
                ctx.font = "bold 28px Arial"
                ctx.textAlign = "center"
                ctx.fillText(label, button.x + button.w / 2, button.y + 17)
                ctx.textAlign = "left"
                panel.buttons.push(button)
            }
            ctx.font = "26px Arial"
            ctx.fillStyle = "#a9bac4"
            ctx.textAlign = "center"
            ctx.fillText(`${spec.page + 1} / ${pages}`, W / 2, navY + 18)
            ctx.textAlign = "left"
        }
        //shrink the panel to what is on it, then paint the background underneath
        if (pages === 1) used = Math.max(used, y)
        for (const button of panel.buttons) used = Math.max(used, button.y + button.h)
        const cropHeight = Math.min(H, Math.max(240, used + 32))
        panel.crop = cropHeight / H
        ctx.globalCompositeOperation = "destination-over"
        roundRect(ctx, 4, 4, W - 8, cropHeight - 8, 28)
        ctx.lineWidth = 4
        ctx.strokeStyle = "rgba(120,160,190,0.6)"
        ctx.stroke()
        ctx.fillStyle = "rgba(14,17,24,0.94)"
        ctx.fill()
        ctx.globalCompositeOperation = "source-over"
        panel.dirty = true
    }

    //**********************************************************************
    // game state helpers
    //**********************************************************************
    const $ = id => document.getElementById(id)
    let chooseDirty = true
    let chooseSpec = null
    function isLevelPoolOpen() { //the level pool is a popover on top of the training picker
        const pool = $("level-pool")
        try { return !!pool && pool.matches(":popover-open") } catch (error) { return false }
    }
    //during a headset session the browser stops drawing the 2D page, so CSS fades never finish and the
    //computed opacity can sit at 0 forever. Use the value the game set as the target instead
    function targetStyle(el, name) {
        return el.style[name] || getComputedStyle(el)[name]
    }
    function isChooseVisible() {
        if (isLevelPoolOpen()) return true
        const grid = $("choose-grid")
        if (!grid || !grid.firstElementChild) return false
        return targetStyle(grid, "visibility") !== "hidden" && targetStyle(grid, "display") !== "none" && parseFloat(targetStyle(grid, "opacity")) > 0.05
    }
    function getMode() {
        if (ui.sub && !isChooseVisible()) return ui.sub //VR settings, game settings, tech list, eject tech
        if (typeof levelEditor !== "undefined" && levelEditor.isActive) return "unsupported"
        if (typeof build !== "undefined" && build.isExperimentSelection) return "unsupported"
        if (isChooseVisible()) return "choose"
        if (typeof simulation === "undefined") return "unsupported"
        if (simulation.onTitlePage) return "title"
        if (simulation.paused) return "pause"
        return "play"
    }

    //keyboard events into the game, so remapped keys, jump buffering and the title page player all work
    const heldKeys = new Set()
    function keyName(code) {
        if (code.startsWith("Key")) return code.slice(3).toLowerCase()
        if (code === "Space") return " "
        return code
    }
    function sendKey(type, code) {
        if (!code) return
        document.body.dispatchEvent(new KeyboardEvent(type, { code, key: keyName(code), bubbles: true, cancelable: true }))
    }
    function holdKey(code, isDown) {
        if (!code) return
        if (isDown && !heldKeys.has(code)) {
            heldKeys.add(code)
            sendKey("keydown", code)
        } else if (!isDown && heldKeys.has(code)) {
            heldKeys.delete(code)
            sendKey("keyup", code)
        }
    }
    function tapKey(code) {
        sendKey("keydown", code)
        sendKey("keyup", code)
    }
    function releaseAllKeys() {
        for (const code of [...heldKeys]) holdKey(code, false)
        if (typeof input !== "undefined") input.reset()
    }
    function pauseGame() { if (getMode() === "play") tapKey(input.key.pause) }
    function resumeGame() { if (getMode() === "pause") tapKey(input.key.pause) }

    let lastMouse = { x: -1, y: -1 }
    function moveMouse(x, y) {
        if (Math.abs(x - lastMouse.x) < 0.25 && Math.abs(y - lastMouse.y) < 0.25) return
        lastMouse = { x, y }
        document.body.dispatchEvent(new MouseEvent("mousemove", { clientX: x, clientY: y, bubbles: true }))
    }

    //**********************************************************************
    // session
    //**********************************************************************
    let session = null
    let refSpace = null
    let glLayer = null
    let sessionMode = "immersive-vr"
    let lastFrameTime = 0
    let tickAccumulator = 0
    let needsRecenter = true
    let savedFps = null
    let lastHealth = null
    const stats = { fps: 0, tickMs: 0, frames: 0, last: 0 }
    const ui = { sub: null, cached: null, pressCooldown: 0, mode: "", modeChangedAt: 0, statusText: "" }

    async function start(mode = "immersive-vr") {
        if (session) return
        if (!navigator.xr) throw new Error("WebXR is not available in this browser")
        sessionMode = mode
        const init = { requiredFeatures: [], optionalFeatures: ["local-floor", "hand-tracking", "bounded-floor"] }
        session = await navigator.xr.requestSession(mode, init)
        try {
            if (!gl) {
                initGL()
                createPanels()
            }
            await gl.makeXRCompatible()
            glLayer = new XRWebGLLayer(session, gl, { antialias: true, alpha: mode === "immersive-ar", framebufferScaleFactor: 1 })
            if ("fixedFoveation" in glLayer) glLayer.fixedFoveation = 0.5
            session.updateRenderState({ baseLayer: glLayer, depthNear: 0.05, depthFar: 100 })
            try {
                refSpace = await session.requestReferenceSpace("local-floor")
            } catch (error) {
                refSpace = (await session.requestReferenceSpace("local")).getOffsetReferenceSpace(new XRRigidTransform({ x: 0, y: -1.6, z: 0 }))
            }
            refSpace.addEventListener?.("reset", () => { needsRecenter = true })
            applyRefreshRate()
        } catch (error) {
            session.end().catch(() => { })
            session = null
            throw error
        }
        session.addEventListener("end", onSessionEnd)
        session.addEventListener("visibilitychange", () => {
            if (session && session.visibilityState !== "visible") { //system menu or headset off, let go of everything
                releaseAllKeys()
                pauseGame()
            }
        })
        session.addEventListener("inputsourceschange", () => { for (const side of ["left", "right"]) hands[side].suppress = true })

        //the game now thinks the window is the VR screen
        const { w, h } = viewSize()
        shim.viewWidth = w
        shim.viewHeight = h
        shim.activate()
        window.dispatchEvent(new Event("resize"))
        //the game is fed exactly 60 ticks per second, so take its fps cap off while in VR
        if (typeof simulation !== "undefined") {
            savedFps = {
                fpsCapDefault: simulation.fpsCapDefault,
                setting: localSettings.fpsCapDefault,
                estimated: localSettings.estimatedDisplayFps,
                select: $("fps-select") ? $("fps-select").value : null
            }
            const isAtDefault = simulation.fpsCap === simulation.fpsCapDefault
            simulation.fpsCapDefault = 999999999
            if (isAtDefault) {
                simulation.fpsCap = simulation.fpsCapDefault
                simulation.fpsInterval = 1000 / simulation.fpsCap
            }
        }

        screen.texture = screen.texture || createTexture()
        screen.build()
        needsRecenter = true
        lastFrameTime = 0
        tickAccumulator = 0
        lastHealth = null
        ui.sub = null
        document.body.classList.add("xr-presenting")
        session.requestAnimationFrame(onXRFrame)
    }

    function applyRefreshRate() {
        if (!session || !session.updateTargetFrameRate || !session.supportedFrameRates) return
        const rates = Array.from(session.supportedFrameRates)
        if (!rates.length) return
        const target = rates.reduce((best, rate) => Math.abs(rate - settings.refreshRate) < Math.abs(best - settings.refreshRate) ? rate : best, rates[0])
        session.updateTargetFrameRate(target).catch(() => { })
    }

    function stop() {
        if (session) session.end().catch(() => { })
    }

    function onSessionEnd() {
        releaseAllKeys()
        pauseGame()
        session = null
        glLayer = null
        shim.deactivate()
        window.dispatchEvent(new Event("resize"))
        if (savedFps && typeof simulation !== "undefined") { //put the fps cap back, the title page fps check may have run at 60 in VR
            simulation.fpsCapDefault = savedFps.fpsCapDefault
            simulation.fpsCap = simulation.fpsCapDefault
            simulation.fpsInterval = 1000 / simulation.fpsCap
            localSettings.fpsCapDefault = savedFps.setting
            localSettings.estimatedDisplayFps = savedFps.estimated
            if (savedFps.select !== null && $("fps-select")) $("fps-select").value = savedFps.select
            if (localSettings.isAllowed) localStorage.setItem("localSettings", JSON.stringify(localSettings))
            savedFps = null
        }
        document.body.classList.remove("xr-presenting")
        updateButtons()
    }

    function recenter(viewerPose) {
        const m = viewerPose.transform.matrix
        const forward = [-m[8], 0, -m[10]]
        const yaw = Math.atan2(-forward[0], -forward[2])
        screen.frame = M4.mul(M4.translate(m[12], m[13] - 0.05, m[14]), M4.rotY(yaw))
        screen.frameInv = M4.inv(screen.frame)
        layoutPanels()
        for (const side of ["left", "right"]) aimFilters[side].u.reset(), aimFilters[side].v.reset()
    }

    //**********************************************************************
    // input: hands and controllers
    //**********************************************************************
    const JOINTS = 25
    const TIP = { thumb: 4, index: 9, middle: 14, ring: 19, pinky: 24 }
    const BONES = [[0, 1], [1, 2], [2, 3], [3, 4]]
    for (const base of [5, 10, 15, 20]) BONES.push([0, base], [base, base + 1], [base + 1, base + 2], [base + 2, base + 3], [base + 3, base + 4])
    const PINCH = { index: [0.018, 0.034], middle: [0.017, 0.034], ring: [0.016, 0.032] } //start and release distance between finger tips, metres

    function makeHand() {
        return {
            present: false, isHand: false, source: null, jointSpaces: null,
            poses: new Float32Array(JOINTS * 16), radii: new Float32Array(JOINTS),
            pinch: { index: false, middle: false, ring: false },
            pinchEdge: { index: 0, middle: 0, ring: 0 }, //1 pressed this frame, -1 released
            pinchPoint: [0, 0, 0],
            ray: null, palmNormal: [0, 1, 0], palmFacing: false,
            buttons: [], buttonsPrev: [], axes: [0, 0, 0, 0],
            suppress: false, //ignore held inputs until released, set when a menu closes under your finger
            joystick: null,
            gunStickReady: true,
        }
    }
    const hands = { left: makeHand(), right: makeHand() }
    const aimFilters = { left: { u: new OneEuro(1.5, 2), v: new OneEuro(1.5, 2) }, right: { u: new OneEuro(1.5, 2), v: new OneEuro(1.5, 2) } }
    const jointPos = (hand, i) => [hand.poses[i * 16 + 12], hand.poses[i * 16 + 13], hand.poses[i * 16 + 14]]

    function readInput(frame, viewerPose) {
        for (const side of ["left", "right"]) {
            const hand = hands[side]
            hand.present = false
            hand.ray = null
            hand.pinchEdge.index = hand.pinchEdge.middle = hand.pinchEdge.ring = 0
        }
        const head = [viewerPose.transform.position.x, viewerPose.transform.position.y, viewerPose.transform.position.z]
        for (const source of session.inputSources) {
            if (source.targetRayMode === "gaze" || source.targetRayMode === "screen") continue
            const side = source.handedness === "left" ? "left" : "right"
            const hand = hands[side]
            if (hand.present) continue //two sources claiming one side, keep the first
            const rayPose = frame.getPose(source.targetRaySpace, refSpace)
            hand.ray = rayPose ? rayFromPose(rayPose) : null
            if (source.hand) {
                if (hand.source !== source) {
                    hand.source = source
                    hand.jointSpaces = Array.from(source.hand.values())
                }
                let ok = false
                if (frame.fillPoses && frame.fillJointRadii) {
                    ok = frame.fillPoses(hand.jointSpaces, refSpace, hand.poses) && frame.fillJointRadii(hand.jointSpaces, hand.radii)
                } else {
                    ok = true
                    for (let i = 0; i < JOINTS; i++) {
                        const pose = frame.getJointPose(hand.jointSpaces[i], refSpace)
                        if (!pose) { ok = false; break }
                        hand.poses.set(pose.transform.matrix, i * 16)
                        hand.radii[i] = pose.radius || 0.008
                    }
                }
                if (!ok) continue
                hand.present = true
                hand.isHand = true
                const thumb = jointPos(hand, TIP.thumb)
                for (const finger of ["index", "middle", "ring"]) {
                    const d = V3.dist(thumb, jointPos(hand, TIP[finger]))
                    const was = hand.pinch[finger]
                    const now = was ? d < PINCH[finger][1] : d < PINCH[finger][0]
                    hand.pinch[finger] = now
                    hand.pinchEdge[finger] = now === was ? 0 : now ? 1 : -1
                }
                hand.pinchPoint = V3.lerp(thumb, jointPos(hand, TIP.index), 0.5)
                //palm normal from the wrist and the index and pinky knuckles, flipped for the left hand
                const wrist = jointPos(hand, 0)
                const a = V3.sub(jointPos(hand, 5), wrist), b = V3.sub(jointPos(hand, 20), wrist)
                hand.palmNormal = V3.norm(side === "right" ? V3.cross(a, b) : V3.cross(b, a))
                const toHead = V3.norm(V3.sub(head, wrist))
                const facing = V3.dot(hand.palmNormal, toHead)
                hand.palmFacing = hand.palmFacing ? facing > 0.35 : facing > 0.55
            } else if (source.gamepad) {
                hand.present = true
                hand.isHand = false
                hand.source = source
                hand.jointSpaces = null
                const gripPose = source.gripSpace ? frame.getPose(source.gripSpace, refSpace) : null
                hand.grip = gripPose ? gripPose.transform.matrix : (rayPose ? rayPose.transform.matrix : null)
                hand.buttonsPrev = hand.buttons
                hand.buttons = source.gamepad.buttons.map(button => button.pressed)
                hand.axes = Array.from(source.gamepad.axes)
                hand.palmFacing = false
            }
        }
        for (const side of ["left", "right"]) {
            const hand = hands[side]
            if (!hand.present) {
                hand.pinch.index = hand.pinch.middle = hand.pinch.ring = false
                hand.joystick = null
                hand.palmFacing = false
            }
        }
    }
    const pressed = (hand, i) => !!hand.buttons[i]
    const pressedEdge = (hand, i) => !!hand.buttons[i] && !hand.buttonsPrev[i]
    function selectDown(hand) { return hand.isHand ? hand.pinch.index : pressed(hand, 0) }
    function selectEdge(hand) { return hand.isHand ? hand.pinchEdge.index === 1 : pressedEdge(hand, 0) || pressedEdge(hand, 4) }

    function pulse(hand, intensity, ms) {
        const actuator = hand.source && hand.source.gamepad && hand.source.gamepad.hapticActuators && hand.source.gamepad.hapticActuators[0]
        if (actuator && actuator.pulse) actuator.pulse(intensity, ms).catch?.(() => { })
    }

    //**********************************************************************
    // menus
    //**********************************************************************
    const controlsHelp = {
        hands: "HANDS: point with your right hand to aim · right index pinch = fire · right middle pinch = field · left index pinch and drag = move (drag up to jump, down to crouch) · left middle / ring pinch = next / previous gun · look at your left palm for the wrist menu, poke it with your right finger",
        controllers: "CONTROLLERS: aim with the right controller · trigger = fire · grip = field · left stick = move · A / X or stick up = jump · right stick = switch gun · B = next gun · Y = pause",
    }
    //read any of the game's html menus into a VR menu: clickable things become buttons,
    //text between them becomes paragraphs, checkboxes and selected options show as ticked
    const CLICKABLE = 'button, [onclick], [role="button"], [role="checkbox"], [role="tab"], [role="option"], [role="menuitem"], input[type="checkbox"], input[type="radio"], input[type="button"], input[type="submit"], [popovertarget], [data-level], #exit, [id^="choose-"]'
    const SKIPPED = 'a[href], select, textarea, input, script, style, template, img, svg, canvas, video, audio' //links leave the page and text fields need a keyboard
    function cleanText(text) {
        return String(text || "").replace(/ /g, " ").replace(/[ \t]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{2,}/g, "\n").trim()
    }
    function isShown(el) {
        if (!el.getClientRects().length) return false
        const style = getComputedStyle(el)
        return style.visibility !== "hidden" && style.display !== "none" && parseFloat(el.style.opacity || "1") > 0.02 //computed opacity can be stuck mid fade, see targetStyle()
    }
    function isCheckable(el) {
        return el.matches('[role="checkbox"], [role="tab"], input[type="checkbox"], input[type="radio"], .level-chip') || el.hasAttribute("aria-pressed")
    }
    function isChecked(el) {
        if (el.matches('input[type="checkbox"], input[type="radio"]')) return el.checked
        if (el.classList.contains("level-chip")) return !el.classList.contains("level-chip-out") //in the level pool
        if (["aria-checked", "aria-pressed", "aria-selected", "aria-current"].some(name => el.getAttribute(name) === "true")) return true
        return /selected/.test(el.getAttribute("class") || "")
    }
    //orb icons are empty elements, say what they are instead: "2 fewer heal ammo each level"
    function orbName(el) {
        const help = el.getAttribute("data-help") || ""
        return help.startsWith("orb-") && !el.textContent.trim() ? help.slice(4) : null
    }
    function separator(el) { //what goes around an element's text: nothing inline, a space in a flex row (like the level pool's route), a line break for blocks
        if (getComputedStyle(el).display.startsWith("inline")) return ""
        const parent = el.parentElement && getComputedStyle(el.parentElement)
        return parent && parent.display.includes("flex") && parent.flexDirection.startsWith("row") ? " " : "\n"
    }
    function textOf(node, withOrbs = true) { //like innerText, with orbs named
        let out = ""
        for (const child of node.childNodes) {
            if (child.nodeType === Node.TEXT_NODE) { out += child.textContent; continue }
            if (child.nodeType !== Node.ELEMENT_NODE) continue
            if (child.tagName === "BR") { out += "\n"; continue }
            const orb = orbName(child)
            if (orb) { if (withOrbs) out += ` ${orb} `; continue }
            if (child.matches(SKIPPED) || !isShown(child)) continue
            const gap = separator(child)
            out += gap + textOf(child, withOrbs) + gap
        }
        return out
    }
    function readMenu(root) {
        const entries = []
        let text = ""
        const flush = () => {
            const clean = cleanText(text)
            if (clean && /[a-z0-9]/i.test(clean)) entries.push({ kind: "text", text: clean })
            text = ""
        }
        const visit = node => {
            for (const child of node.childNodes) {
                if (child.nodeType === Node.TEXT_NODE) { text += child.textContent; continue }
                if (child.nodeType !== Node.ELEMENT_NODE) continue
                if (child.tagName === "BR") { text += "\n"; continue }
                const orb = orbName(child)
                if (orb) { text += ` ${orb} `; continue }
                if (!isShown(child)) continue
                if (child.matches(CLICKABLE)) {
                    if (child.matches('a[target="_blank"], input[type="file"]')) continue
                    flush()
                    entries.push({ kind: "button", el: child })
                    continue
                }
                if (child.matches(".research-card, .cancel-card")) { //greyed out research or cancel in a draft
                    flush()
                    entries.push({ kind: "button", el: child, disabled: true })
                    continue
                }
                if (child.matches('[role="meter"], [role="progressbar"]')) { //the difficulty readout
                    const now = child.getAttribute("aria-valuenow"), max = child.getAttribute("aria-valuemax")
                    if (now !== null) {
                        flush()
                        entries.push({ kind: "text", text: `${child.getAttribute("aria-label") || "value"}: ${now}${max !== null ? " / " + max : ""}` })
                    }
                    continue
                }
                if (child.matches(SKIPPED)) continue
                const gap = separator(child)
                text += gap
                visit(child)
                text += gap
            }
        }
        visit(root)
        flush()
        const reasons = new Set() //why options are greyed out, said once instead of on every option
        const items = entries.map((entry, i) => {
            if (entry.kind === "text") return { id: "text-" + i, kind: "text", text: entry.text }
            const el = entry.el
            const full = cleanText(textOf(el))
            const titleEl = el.querySelector(".grid-title")
            let label, sub
            if (titleEl) { //a draft card: the title, then its description
                label = cleanText(textOf(titleEl, false))
                const at = full.indexOf(label)
                sub = at === -1 ? full : full.slice(at + label.length)
            } else {
                const lines = full.split("\n")
                label = lines[0]
                sub = lines.slice(1).join(" ")
            }
            if (!label && el.labels && el.labels[0]) label = cleanText(el.labels[0].innerText)
            label = (label || el.getAttribute("aria-label") || el.dataset.level || el.value || "?").replace(/\s+/g, " ").trim()
            const disabled = entry.disabled || el.disabled === true || el.getAttribute("aria-disabled") === "true"
            if (disabled && el.title) reasons.add(el.title.trim())
            return { id: "choice-" + i, label, sub: cleanText(sub).replace(/\s+/g, " "), checkable: isCheckable(el), checked: isChecked(el), disabled, onPress: () => el.click() }
        })
        if (reasons.size) items.splice(items[0] && items[0].kind === "text" ? 1 : 0, 0, { id: "reasons", kind: "text", text: "greyed out: " + [...reasons].join(" · ") })
        return items
    }
    function menuTitle(root, poolOpen) {
        if (poolOpen) return "level pool"
        if (root.querySelector(".difficulty-options-grid")) return "difficulty"
        if (root.querySelector(".training-picker")) return "levels"
        if (root.querySelector(".constraint-module")) return "constraint"
        return "choose"
    }

    //the pause menu's tech list with descriptions, read only
    function describe(thing) {
        try { return htmlToText(thing.descriptionFunction ? thing.descriptionFunction() : thing.description) } catch (error) { return "" }
    }
    function techSpec() {
        const items = []
        try {
            const field = m.fieldUpgrades[m.fieldMode]
            if (field) items.push({ id: "t-field", label: "field: " + field.name, sub: describe(field), info: true, subLines: 5 })
            for (const index of b.inventory) {
                const gun = b.guns[index]
                if (gun) items.push({ id: "t-gun-" + index, label: "gun: " + gun.name, sub: describe(gun), info: true, subLines: 5 })
            }
            tech.tech.forEach((t, i) => {
                if (t.count > 0 && !t.isInstant) items.push({ id: "t-" + i, label: t.name + (t.count > 1 ? ` (${t.count}x)` : ""), sub: describe(t), info: true, subLines: 5 })
            })
        } catch (error) {
            console.error(error)
        }
        if (items.length === 0) items.push({ id: "t-none", kind: "text", text: "no tech yet" })
        items.push({ id: "back", label: "back", big: true, accent: "rgba(30,110,80,0.95)", onPress: () => { ui.sub = null } })
        return { title: "tech", items, page: 0 }
    }

    //paradigm shift lets you eject tech from the pause menu, this presses the same cards
    function canEjectTech() {
        return typeof tech !== "undefined" && tech.isPauseEjectTech && !simulation.isChoosing && m.immuneCycle < m.cycle
    }
    function ejectSpec() {
        const items = []
        if (canEjectTech()) {
            tech.tech.forEach((t, i) => {
                const card = $(`${i}-pause-tech`)
                if (t.count > 0 && !t.isInstant && card && card.onclick) {
                    items.push({ id: "e-" + i, label: t.name + (t.count > 1 ? ` (${t.count}x)` : ""), onPress: () => { card.click(); ui.cached = null } })
                }
            })
        }
        const cost = typeof tech !== "undefined" && tech.pauseEjectTech ? tech.pauseEjectTech.toFixed(1) : "?"
        items.push({ id: "back", label: "back", big: true, accent: "rgba(30,110,80,0.95)", onPress: () => { ui.sub = null } })
        return { title: "eject tech", text: items.length > 1 ? `ejecting a tech banishes it and costs ${cost} health` : "nothing can be ejected right now", textLines: 2, items, page: 0 }
    }

    function menuSpec(mode) {
        const exitItem = { id: "exit-vr", label: "exit VR", onPress: stop }
        const settingsItem = { id: "settings", label: "VR settings", onPress: () => { ui.sub = "settings" } }
        const gameSettingsItem = { id: "game-settings", label: "game settings", onPress: () => { ui.sub = "game" } }
        const backItem = { id: "back", label: "back", big: true, accent: "rgba(30,110,80,0.95)", onPress: () => { ui.sub = null } }
        if (mode === "title") {
            const items = [{ id: "start", label: "START", big: true, accent: "rgba(30,110,80,0.95)", onPress: () => simulation.startGame() }]
            const continueButton = $("continue-button")
            if (continueButton && getComputedStyle(continueButton).display !== "none") items.push({ id: "continue", label: "continue", big: true, onPress: () => saveGame.continueRun() })
            items.push({ id: "community", label: "community levels", onPress: () => level.chooseCommunityTraining() }, gameSettingsItem, settingsItem, exitItem)
            return { title: "n-gon VR", text: `${controlsHelp.hands}\n${controlsHelp.controllers}`, textLines: 9, items }
        }
        if (mode === "pause") {
            const tech = htmlToText($("right-HUD") ? $("right-HUD").innerHTML : "").split("\n").filter(Boolean)
            const items = [{ id: "resume", label: "resume", big: true, accent: "rgba(30,110,80,0.95)", onPress: resumeGame }]
            items.push({ id: "tech-list", label: "tech details", onPress: () => { ui.sub = "tech" } })
            if (canEjectTech()) items.push({ id: "eject", label: "eject tech", onPress: () => { ui.sub = "eject" } })
            items.push(gameSettingsItem, settingsItem, { id: "recenter", label: "recenter", onPress: () => { needsRecenter = true } }, exitItem)
            return { title: "PAUSED", text: tech.length ? "tech: " + tech.join(" · ") : "no tech yet", textLines: 8, items }
        }
        if (mode === "game") { //the game's own settings, the same checkboxes as the title page and the pause menu
            const ls = typeof localSettings !== "undefined" ? localSettings : {}
            const items = [
                { id: "g-perf", label: "performance mode", checkable: true, checked: !!ls.isHideHUD, onPress: () => build.hideHUD() },
                { id: "g-num", label: "damage numbers", checkable: true, checked: !!ls.showDmgNumbers, onPress: () => build.showDmgNumbers() },
                { id: "g-los", label: "line of sight", checkable: true, checked: !!ls.isLineOfSight, onPress: () => build.lineOfSight() },
            ]
            if (simulation.onTitlePage) items.push({ id: "g-pool", label: "level pool", onPress: () => { ui.sub = null; levelPoolMenu.showProgression() } })
            items.push(backItem)
            return { title: "game settings", text: "performance mode hides some effects and HUD details, line of sight lets walls block your view (low performance)", textLines: 3, items }
        }
        if (mode === "tech" || mode === "eject") { //built once when opened, describing every tech calls into the game
            if (!ui.cached || ui.cached.mode !== mode) ui.cached = { mode, spec: mode === "tech" ? techSpec() : ejectSpec() }
            return ui.cached.spec
        }
        if (mode === "settings") {
            const rates = session && session.supportedFrameRates ? Array.from(session.supportedFrameRates) : [72, 90, 120]
            const cycle = (list, value) => list[(list.indexOf(value) + 1) % list.length]
            const change = (fn, rebuild = true) => () => { fn(); saveSettings(); if (rebuild) screen.build() }
            return {
                title: "VR settings",
                text: `${stats.fps} fps · game tick ${stats.tickMs.toFixed(1)} ms · ${sessionMode === "immersive-ar" ? "passthrough" : "VR"}`,
                textLines: 1,
                items: [
                    { id: "rate", label: `refresh ${settings.refreshRate} Hz`, onPress: change(() => { settings.refreshRate = cycle(rates, settings.refreshRate) || rates[0]; applyRefreshRate() }, false) },
                    { id: "res", label: `game ${settings.resolution}`, onPress: change(() => { settings.resolution = cycle(resolutions, settings.resolution) || "1600x900"; const { w, h } = viewSize(); shim.viewWidth = w; shim.viewHeight = h; window.dispatchEvent(new Event("resize")) }) },
                    { id: "curved", label: settings.curved ? "screen curved" : "screen flat", onPress: change(() => { settings.curved = !settings.curved }) },
                    { id: "closer", label: "closer", onPress: change(() => { settings.distance = Math.max(0.8, +(settings.distance - 0.2).toFixed(2)) }) },
                    { id: "further", label: "further", onPress: change(() => { settings.distance = Math.min(6, +(settings.distance + 0.2).toFixed(2)) }) },
                    { id: "smaller", label: "smaller", onPress: change(() => { settings.width = Math.max(0.8, +(settings.width - 0.2).toFixed(2)) }) },
                    { id: "bigger", label: "bigger", onPress: change(() => { settings.width = Math.min(8, +(settings.width + 0.2).toFixed(2)) }) },
                    { id: "lower", label: "lower", onPress: change(() => { settings.height = +(settings.height - 0.1).toFixed(2) }) },
                    { id: "higher", label: "higher", onPress: change(() => { settings.height = +(settings.height + 0.1).toFixed(2) }) },
                    { id: "hand", label: settings.leftHanded ? "left handed" : "right handed", onPress: change(() => { settings.leftHanded = !settings.leftHanded; releaseAllKeys() }, false) },
                    { id: "smooth", label: `aim smoothing ${["off", "low", "high"][settings.aimSmoothing]}`, onPress: change(() => { settings.aimSmoothing = (settings.aimSmoothing + 1) % 3 }, false) },
                    { id: "ray", label: settings.showAimRay ? "aim ray on" : "aim ray off", onPress: change(() => { settings.showAimRay = !settings.showAimRay }, false) },
                    { id: "hands", label: settings.showHands ? "hands shown" : "hands hidden", onPress: change(() => { settings.showHands = !settings.showHands }, false) },
                    { id: "reset", label: "defaults", onPress: change(() => { Object.assign(settings, defaults); applyRefreshRate(); const { w, h } = viewSize(); shim.viewWidth = w; shim.viewHeight = h; window.dispatchEvent(new Event("resize")) }) },
                    { id: "recenter", label: "recenter", onPress: () => { needsRecenter = true } },
                    backItem,
                    exitItem,
                ]
            }
        }
        if (mode === "choose") {
            const poolOpen = isLevelPoolOpen()
            const root = poolOpen ? $("level-pool") : $("choose-grid")
            const first = root.firstElementChild
            if (chooseDirty || !chooseSpec || chooseSpec.poolOpen !== poolOpen) {
                chooseDirty = false
                const keepPage = chooseSpec && chooseSpec.poolOpen === poolOpen && chooseSpec.first === first
                const items = readMenu(root)
                if (!poolOpen && typeof level !== "undefined" && level.isTrainingMenuOpen && level.isTrainingMenuOpen()) {
                    items.push({ id: "close-training", label: "close", big: true, onPress: () => level.closeTrainingMenu() }) //the title page picker has no close button, it closes with escape
                }
                if (!items.some(item => item.onPress)) { //never leave you stuck in a menu with nothing to press
                    items.push({ id: "fallback-continue", label: "continue", big: true, onPress: () => { if (typeof level !== "undefined") level.unPause() } })
                }
                chooseSpec = { title: menuTitle(root, poolOpen), items, page: keepPage ? chooseSpec.page : 0, poolOpen, first }
            }
            return chooseSpec
        }
        if (mode === "unsupported") {
            return { title: "flat screen only", text: "the experiment builder and level editor need a mouse and keyboard, exit VR to use them", items: [exitItem] }
        }
        return null
    }

    function wristSpec(mode) {
        const items = []
        if (mode === "play") items.push({ id: "w-pause", label: "pause", onPress: pauseGame })
        else if (mode === "pause") items.push({ id: "w-resume", label: "resume", onPress: resumeGame })
        else items.push({ id: "w-back", label: ui.sub ? "back" : "-", onPress: () => { ui.sub = null }, disabled: !ui.sub })
        items.push({ id: "w-gun", label: "next gun", onPress: () => tapKey(input.key.nextGun), disabled: mode !== "play" })
        items.push({ id: "w-settings", label: "settings", onPress: () => { if (getMode() === "play") pauseGame(); ui.sub = "settings" } })
        items.push({ id: "w-recenter", label: "recenter", onPress: () => { needsRecenter = true } })
        return items
    }
    function drawWrist(items) {
        const ctx = wristPanel.ctx, W = wristPanel.canvas.width, H = wristPanel.canvas.height
        ctx.clearRect(0, 0, W, H)
        roundRect(ctx, 3, 3, W - 6, H - 6, 30)
        ctx.fillStyle = "rgba(14,17,24,0.92)"
        ctx.fill()
        wristPanel.buttons = []
        const bw = (W - 42) / 2, bh = (H - 42) / 2
        items.forEach((item, i) => {
            const x = 14 + (i % 2) * (bw + 14), y = 14 + Math.floor(i / 2) * (bh + 14)
            roundRect(ctx, x, y, bw, bh, 22)
            ctx.fillStyle = item.disabled ? "rgba(50,54,60,0.7)" : wristPanel.hover === item.id ? "rgba(70,150,190,0.95)" : "rgba(42,52,66,0.95)"
            ctx.fill()
            ctx.fillStyle = item.disabled ? "#777" : "#f2f7fa"
            ctx.font = "bold 40px Arial"
            ctx.textAlign = "center"
            ctx.textBaseline = "middle"
            ctx.fillText(item.label, x + bw / 2, y + bh / 2)
            wristPanel.buttons.push({ id: item.id, x, y, w: bw, h: bh, onPress: item.onPress, disabled: item.disabled })
        })
        ctx.textAlign = "left"
        ctx.textBaseline = "top"
        wristPanel.dirty = true
    }

    function pressButton(panel, button, hand) {
        const now = performance.now()
        if (!button || button.disabled || now < ui.pressCooldown || now - panel.openedAt < 300) return false
        ui.pressCooldown = now + 250
        if (hand) pulse(hand, 0.35, 18)
        try {
            button.onPress && button.onPress()
        } catch (error) {
            console.error(error)
        }
        panel.signature = "" //redraw
        for (const side of ["left", "right"]) hands[side].suppress = true //the pinch that pressed this must not also fire or jump
        return true
    }

    //**********************************************************************
    // HUD, copied from the game's html every few ticks
    //**********************************************************************
    function hudSignature() {
        if (typeof m === "undefined") return ""
        const health = Math.max(0, m.health) / (m.maxHealth || 1)
        return [health.toFixed(3), (m.energy / (m.maxEnergy || 1)).toFixed(2), m.maxHealth, $("field").innerHTML, $("guns").innerHTML, b.activeGun, $("text-log").style.display, $("text-log").innerHTML].join("|")
    }
    function drawHudLeft() {
        const ctx = hudLeft.ctx, W = hudLeft.canvas.width, H = hudLeft.canvas.height
        ctx.clearRect(0, 0, W, H)
        roundRect(ctx, 3, 3, W - 6, H - 6, 24)
        ctx.fillStyle = "rgba(14,17,24,0.72)"
        ctx.fill()
        ctx.textBaseline = "top"
        ctx.textAlign = "left"
        const bar = (y, label, fraction, color, extra) => {
            ctx.fillStyle = "#aab7bf"
            ctx.font = "bold 24px Arial"
            ctx.fillText(label, 24, y)
            roundRect(ctx, 24, y + 32, W - 48, 30, 8)
            ctx.fillStyle = "rgba(255,255,255,0.12)"
            ctx.fill()
            if (fraction > 0) {
                roundRect(ctx, 24, y + 32, Math.max(16, (W - 48) * Math.min(1, fraction)), 30, 8)
                ctx.fillStyle = color
                ctx.fill()
            }
            if (extra) {
                ctx.fillStyle = "#e9f1f5"
                ctx.font = "22px Arial"
                ctx.textAlign = "right"
                ctx.fillText(extra, W - 24, y)
                ctx.textAlign = "left"
            }
        }
        const health = Math.max(0, m.health), energy = Math.max(0, m.energy)
        bar(20, "HEALTH", health / (m.maxHealth || 1), health / m.maxHealth < 0.3 ? "#ff3b4e" : "#e9586a", `${Math.round(health * 100)} / ${Math.round(m.maxHealth * 100)}`)
        let defense = 0
        try { defense = 1 - m.defense() } catch (error) { }
        if (defense > 0.01) {
            ctx.fillStyle = "rgba(120,170,255,0.8)"
            ctx.fillRect(24, 88, (W - 48) * Math.min(1, defense), 6)
        }
        bar(104, "ENERGY", energy / (m.maxEnergy || 1), "#38c6e8", `${Math.round(energy * 100)} / ${Math.round(m.maxEnergy * 100)}`)
        let y = 196
        ctx.fillStyle = "#9fb6d8"
        ctx.font = "bold 26px Arial"
        for (const line of wrap(ctx, htmlToText($("field").innerHTML), W - 48).slice(0, 2)) {
            ctx.fillText(line, 24, y)
            y += 32
        }
        y += 10
        const gunNodes = $("guns").children
        for (let i = 0; i < gunNodes.length && y < 560; i++) {
            const isActive = b.inventory[i] === b.activeGun
            ctx.font = isActive ? "bold 28px Arial" : "26px Arial"
            ctx.fillStyle = isActive ? "#ffffff" : "#8c9aa3"
            if (isActive) {
                ctx.fillRect(14, y + 4, 5, 24)
            }
            ctx.fillText(htmlToText(gunNodes[i].innerHTML), 28, y, W - 52)
            y += 36
        }
        //the in game console
        const log = $("text-log")
        if (log && log.style.display !== "none" && log.innerHTML) {
            ctx.font = "22px Arial"
            const lines = wrap(ctx, htmlToText(log.innerHTML), W - 48)
            const maxLines = Math.floor((H - 30 - Math.max(y + 20, 600)) / 27)
            const shown = lines.slice(-maxLines)
            let ly = H - 24 - shown.length * 27
            roundRect(ctx, 14, ly - 10, W - 28, shown.length * 27 + 18, 12)
            ctx.fillStyle = "rgba(255,255,255,0.08)"
            ctx.fill()
            ctx.fillStyle = "#dfe9ee"
            for (const line of shown) {
                ctx.fillText(line, 24, ly)
                ly += 27
            }
        }
        hudLeft.dirty = true
    }
    function drawHudRight(html) {
        const ctx = hudRight.ctx, W = hudRight.canvas.width, H = hudRight.canvas.height
        ctx.clearRect(0, 0, W, H)
        const lines = htmlToText(html).split("\n").filter(Boolean)
        hudRight.visible = lines.length > 0
        if (!lines.length) return
        ctx.font = "22px Arial"
        const wrapped = []
        for (const line of lines) wrapped.push(...wrap(ctx, line, W - 44))
        const shown = wrapped.slice(0, Math.floor((H - 80) / 27))
        const height = Math.min(H - 6, 70 + shown.length * 27)
        roundRect(ctx, 3, 3, W - 6, height, 24)
        ctx.fillStyle = "rgba(14,17,24,0.72)"
        ctx.fill()
        ctx.textBaseline = "top"
        ctx.textAlign = "left"
        ctx.fillStyle = "#aab7bf"
        ctx.font = "bold 24px Arial"
        ctx.fillText("TECH", 22, 20)
        ctx.font = "22px Arial"
        ctx.fillStyle = "#dfe9ee"
        shown.forEach((line, i) => ctx.fillText(line, 22, 58 + i * 27))
        hudRight.dirty = true
    }

    //**********************************************************************
    // the frame
    //**********************************************************************
    function parseColor(css, alpha = 1) {
        const match = /rgba?\(([^)]+)\)/.exec(css || "")
        if (!match) return [1, 1, 1, 0]
        const parts = match[1].split(",").map(s => parseFloat(s))
        return [parts[0] / 255, parts[1] / 255, parts[2] / 255, (parts.length > 3 ? parts[3] : 1) * alpha]
    }
    //the damage flash and the fade between levels are CSS opacity transitions on full screen html overlays.
    //The browser stops running CSS transitions while it isn't drawing the 2D page (during a headset session),
    //so the computed opacity sticks. Run the fade here instead: read the opacity the game asked for and the
    //transition's duration, and ease toward it
    const overlayFades = {}
    function transitionSeconds(style) {
        const props = style.transitionProperty.split(",").map(p => p.trim())
        const durations = style.transitionDuration.split(",").map(d => parseFloat(d) * (d.trim().endsWith("ms") ? 0.001 : 1) || 0)
        for (let i = 0; i < props.length; i++) {
            if (props[i] === "opacity" || props[i] === "all") return durations[i % durations.length]
        }
        return 0
    }
    function overlayColor(id) {
        const el = $(id)
        if (!el) return [0, 0, 0, 0]
        const style = getComputedStyle(el)
        if (style.display === "none" || style.visibility === "hidden") {
            delete overlayFades[id]
            return [0, 0, 0, 0]
        }
        const target = parseFloat(el.style.opacity !== "" ? el.style.opacity : style.opacity) || 0
        const now = performance.now()
        let fade = overlayFades[id]
        if (!fade) {
            fade = overlayFades[id] = { from: target, to: target, start: now, duration: 0 }
        } else if (fade.to !== target) {
            const t = fade.duration > 0 ? Math.min(1, (now - fade.start) / fade.duration) : 1
            fade.from = fade.from + (fade.to - fade.from) * t //start from wherever the last fade had got to
            fade.to = target
            fade.start = now
            fade.duration = transitionSeconds(style) * 1000
        }
        const t = fade.duration > 0 ? Math.min(1, (now - fade.start) / fade.duration) : 1
        const eased = t * t * (3 - 2 * t) //close to the css "ease" curve
        const color = parseColor(style.backgroundColor, fade.from + (fade.to - fade.from) * eased)
        return color[3] > 0.002 ? color : [0, 0, 0, 0]
    }

    let hudTickCount = 0
    let techSignature = null
    let gameTextureReady = false
    const pointerHits = [] //rays drawn this frame

    function onXRFrame(time, frame) {
        if (!session) return
        session.requestAnimationFrame(onXRFrame)
        const viewerPose = frame.getViewerPose(refSpace)
        const dt = lastFrameTime ? Math.min(100, time - lastFrameTime) : TICK_MS
        lastFrameTime = time
        stats.frames++
        if (time - stats.last > 1000) {
            stats.fps = Math.round(stats.frames * 1000 / (time - stats.last))
            stats.frames = 0
            stats.last = time
        }
        if (!viewerPose) return
        if (needsRecenter) {
            recenter(viewerPose)
            needsRecenter = false
        }

        readInput(frame, viewerPose)
        const mode = getMode()
        if (mode !== ui.mode) {
            ui.mode = mode
            ui.cached = null //the tech and eject lists are read again each time they open
            ui.modeChangedAt = time
            for (const side of ["left", "right"]) {
                hands[side].suppress = true
                hands[side].joystick = null
            }
            if (mode === "choose") chooseDirty = true
            menuPanel.openedAt = performance.now()
            menuPanel.hover = null
            if (chooseSpec) chooseSpec.page = 0
        }
        pointerHits.length = 0
        handleInput(mode, dt, viewerPose)

        //advance the game at 60 ticks per second whatever the headset refresh rate is
        tickAccumulator += dt
        let ticked = false
        if (tickAccumulator >= TICK_MS - 2) {
            tickAccumulator = Math.min(tickAccumulator - TICK_MS, TICK_MS)
            const before = performance.now()
            shim.runQueue(before)
            const cost = performance.now() - before
            stats.tickMs += (cost - stats.tickMs) * 0.05
            ticked = true
        }
        if (ticked || !gameTextureReady) {
            uploadCanvas(screen.texture, canvas)
            gameTextureReady = true
        }

        //damage rumble
        if (typeof m !== "undefined" && mode === "play") {
            if (lastHealth !== null && m.health < lastHealth - 0.002) {
                const strength = Math.min(1, 0.3 + (lastHealth - m.health) * 4)
                pulse(hands.left, strength, 70)
                pulse(hands.right, strength, 70)
            }
            lastHealth = m.health
        } else {
            lastHealth = null
        }

        updatePanels(mode, ticked)
        render(frame, viewerPose, mode)
    }

    function handleInput(mode, dt, viewerPose) {
        const dominant = settings.leftHanded ? "left" : "right"
        const offSide = settings.leftHanded ? "right" : "left"
        const main = hands[dominant], off = hands[offSide]
        for (const side of ["left", "right"]) { //clear suppression once everything is let go
            const hand = hands[side]
            if (hand.suppress) {
                const anyDown = hand.isHand ? hand.pinch.index || hand.pinch.middle || hand.pinch.ring : hand.buttons.some(Boolean)
                if (!anyDown || !hand.present) hand.suppress = false
            }
        }

        //wrist menu on the off hand when you look at your palm, poked by the other index finger
        wristPanel.visible = off.present && off.isHand && off.palmFacing
        if (wristPanel.visible) {
            const wrist = jointPos(off, 0)
            const fingers = V3.norm(V3.sub(jointPos(off, 10), wrist))
            const z = off.palmNormal
            const y = V3.norm(V3.sub(fingers, V3.scale(z, V3.dot(fingers, z))))
            const x = V3.cross(y, z)
            const center = V3.add(V3.add(wrist, V3.scale(y, -0.075)), V3.scale(z, 0.03))
            wristPanel.setPose(M4.fromBasis(x, y, z, center))
        }

        const menuVisible = mode !== "play"
        const panels = []
        if (menuVisible && menuPanel.visible) panels.push(menuPanel)
        //poking with index finger tips
        let wristHover = null, menuHover = null
        for (const side of ["left", "right"]) {
            const hand = hands[side]
            if (!hand.present || !hand.isHand) continue
            const tip = jointPos(hand, TIP.index)
            const targets = side === offSide ? panels : [...panels, ...(wristPanel.visible ? [wristPanel] : [])]
            for (const panel of targets) {
                const l = panel.local(tip)
                const key = "poke" + side
                const state = panel[key] || (panel[key] = { prevZ: 1, latched: false })
                if (l.inside && l.z < 0.06 && l.z > -0.05) {
                    const button = panel.buttonAt(l.x, l.y)
                    if (panel === wristPanel) wristHover = button ? button.id : null
                    else menuHover = button ? button.id : menuHover
                    if (!state.latched && state.prevZ > 0.004 && l.z <= 0.004) {
                        state.latched = true
                        if (button) pressButton(panel, button, null)
                    }
                    pointerHits.push({ kind: "poke", point: tip, panel, depth: l.z })
                }
                if (state.latched && (l.z > 0.02 || !l.inside)) state.latched = false
                state.prevZ = l.inside ? l.z : 1
            }
        }

        //rays: the dominant hand aims at the screen in play, any hand points at menus
        for (const side of ["left", "right"]) {
            const hand = hands[side]
            if (!hand.present || !hand.ray) continue
            const isMain = side === dominant
            let nearest = null
            if (menuVisible) {
                for (const panel of panels) {
                    const hit = panel.hitRay(hand.ray.o, hand.ray.d)
                    if (hit && (!nearest || hit.t < nearest.t)) nearest = { ...hit, panel }
                }
            }
            const screenHit = screen.hit(hand.ray.o, hand.ray.d)
            if (nearest) {
                const button = nearest.panel.buttonAt(nearest.x, nearest.y)
                if (!menuHover && button) menuHover = button.id
                const isPokeClose = hand.isHand && V3.dist(jointPos(hand, TIP.index), nearest.point) < 0.12 //finger is close enough to poke, don't also click with the ray
                if (selectEdge(hand) && !hand.suppress && !isPokeClose) pressButton(nearest.panel, button, hand)
                pointerHits.push({ kind: "ray", side, o: hand.ray.o, end: nearest.point, active: !!button, down: selectDown(hand) })
            } else if (isMain && mode === "play" && screenHit) {
                pointerHits.push({ kind: "ray", side, o: hand.ray.o, end: screenHit.point, active: false, down: false, aim: true, u: screenHit.u, v: screenHit.v })
            } else if (menuVisible && screenHit && (mode === "title" || isMain)) {
                pointerHits.push({ kind: "ray", side, o: hand.ray.o, end: screenHit.point, active: false, down: false, faint: true })
            }
            //aim the game's mouse
            if (isMain && screenHit && screenHit.u > -0.3 && screenHit.u < 1.3 && screenHit.v > -0.3 && screenHit.v < 1.3) {
                const { w, h } = viewSize()
                let u = Math.min(1, Math.max(0, screenHit.u)), v = Math.min(1, Math.max(0, screenHit.v))
                if (settings.aimSmoothing > 0) {
                    const minCutoff = settings.aimSmoothing === 1 ? 2.2 : 0.9
                    aimFilters[side].u.minCutoff = aimFilters[side].v.minCutoff = minCutoff
                    u = aimFilters[side].u.filter(u, dt / 1000)
                    v = aimFilters[side].v.filter(v, dt / 1000)
                }
                if (mode === "play" || mode === "title") moveMouse(u * w, v * h)
            }
        }
        if (menuPanel.hover !== menuHover) { menuPanel.hover = menuHover; menuPanel.signature = "" }
        if (wristPanel.hover !== wristHover) { wristPanel.hover = wristHover; wristPanel.signature = "" }

        //game controls
        const intent = { left: false, right: false, up: false, down: false, fire: false, field: false }
        if (mode === "play" || mode === "title") {
            //dominant hand
            if (main.present && !main.suppress) {
                if (main.isHand) {
                    intent.fire = main.pinch.index
                    intent.field = main.pinch.middle
                    if (main.pinchEdge.ring === 1) tapKey(input.key.nextGun)
                } else {
                    intent.fire = pressed(main, 0)
                    intent.field = pressed(main, 1)
                    if (pressed(main, 4)) intent.up = true //A
                    if (pressedEdge(main, 5)) tapKey(input.key.nextGun) //B
                    const sx = main.axes[2] || 0
                    if (main.gunStickReady && Math.abs(sx) > 0.7) {
                        main.gunStickReady = false
                        tapKey(sx > 0 ? input.key.nextGun : input.key.previousGun)
                    } else if (Math.abs(sx) < 0.3) {
                        main.gunStickReady = true
                    }
                    if (pressedEdge(main, 0)) pulse(main, 0.15, 12)
                }
            }
            //off hand moves
            if (off.present && !off.suppress) {
                if (off.isHand) {
                    if (off.pinchEdge.index === 1 && !wristPanel.visible) off.joystick = { anchor: off.pinchPoint.slice(), state: { left: false, right: false, up: false, down: false } }
                    if (!off.pinch.index) off.joystick = null
                    if (off.joystick) {
                        let offset = V3.sub(off.pinchPoint, off.joystick.anchor)
                        const reach = V3.len(offset)
                        if (reach > 0.12) { //drag the anchor along so the stick never runs away from you
                            off.joystick.anchor = V3.add(off.joystick.anchor, V3.scale(offset, (reach - 0.12) / reach))
                            offset = V3.sub(off.pinchPoint, off.joystick.anchor)
                        }
                        const right = [screen.frame[0], screen.frame[1], screen.frame[2]]
                        const dx = V3.dot(offset, right), dy = offset[1]
                        const s = off.joystick.state
                        s.right = dx > (s.right ? 0.014 : 0.024)
                        s.left = dx < -(s.left ? 0.014 : 0.024)
                        s.up = dy > (s.up ? 0.024 : 0.038)
                        s.down = dy < -(s.down ? 0.024 : 0.038)
                        off.joystick.offset = offset
                        Object.assign(intent, { left: intent.left || s.left, right: intent.right || s.right, up: intent.up || s.up, down: intent.down || s.down })
                    }
                    if (off.pinchEdge.middle === 1) tapKey(input.key.nextGun)
                    if (off.pinchEdge.ring === 1) tapKey(input.key.previousGun)
                } else {
                    const sx = off.axes[2] || 0, sy = off.axes[3] || 0
                    intent.left = intent.left || sx < -0.35
                    intent.right = intent.right || sx > 0.35
                    intent.up = intent.up || sy < -0.65 || pressed(off, 4) //stick up or X
                    intent.down = intent.down || sy > 0.65
                    intent.field = intent.field || pressed(off, 0) || pressed(off, 1)
                    if (pressedEdge(off, 5)) pauseGame() //Y
                }
            }
        } else {
            //in menus, Y or the wrist menu closes VR settings and resumes
            for (const hand of [main, off]) {
                if (hand.present && !hand.isHand && pressedEdge(hand, 5)) {
                    if (ui.sub) ui.sub = null
                    else if (mode === "pause") resumeGame()
                }
            }
        }
        if (typeof input !== "undefined") {
            holdKey(input.key.left, intent.left)
            holdKey(input.key.right, intent.right)
            holdKey(input.key.up, intent.up)
            holdKey(input.key.down, intent.down)
            holdKey(input.key.fire, intent.fire)
            holdKey(input.key.field, intent.field)
        }
    }

    function updatePanels(mode, ticked) {
        //menu
        const spec = menuSpec(mode)
        menuPanel.visible = !!spec
        if (spec) {
            if (spec.sig === undefined) spec.sig = spec.items.map(item => item.id + "\u0001" + (item.label || "") + (item.disabled ? 1 : 0) + (item.checked ? 1 : 0) + (item.sub || item.text || "")).join("\u0002")
            const signature = mode + "|" + spec.title + "|" + (spec.text || "") + "|" + spec.sig + "|" + menuPanel.hover + "|" + (spec.page || 0)
            if (signature !== menuPanel.signature) {
                menuPanel.signature = signature
                drawMenu(menuPanel, spec)
            }
            if (menuPanel.dirty) menuPanel.upload()
        }
        //wrist
        if (wristPanel.visible) {
            const items = wristSpec(mode)
            const signature = items.map(item => item.label + (item.disabled ? 1 : 0)).join(",") + wristPanel.hover
            if (signature !== wristPanel.signature) {
                wristPanel.signature = signature
                drawWrist(items)
            }
            if (wristPanel.dirty) wristPanel.upload()
        }
        //HUD
        const showHud = mode !== "title" && mode !== "unsupported" && typeof m !== "undefined" && !(typeof simulation !== "undefined" && simulation.onTitlePage)
        hudLeft.visible = showHud
        if (!showHud) hudRight.visible = false
        if (showHud && ticked && ++hudTickCount % 3 === 0) {
            const signature = hudSignature()
            if (signature !== hudLeft.signature) {
                hudLeft.signature = signature
                drawHudLeft()
            }
            const techHtml = $("right-HUD") ? $("right-HUD").innerHTML : ""
            if (techHtml !== techSignature) {
                techSignature = techHtml
                drawHudRight(techHtml)
            }
            if (techSignature) hudRight.visible = true
        } else if (showHud && techSignature) {
            hudRight.visible = true
        }
        if (hudLeft.visible && hudLeft.dirty) hudLeft.upload()
        if (hudRight.visible && hudRight.dirty) hudRight.upload()
    }

    //**********************************************************************
    // rendering
    //**********************************************************************
    const COLORS = {
        joint: [0.82, 0.88, 0.94, 0.95], bone: [0.6, 0.7, 0.8, 0.85],
        fire: [1, 0.35, 0.35, 1], field: [0.35, 0.75, 1, 1], gun: [0.95, 0.85, 0.3, 1],
        ray: [0.75, 0.9, 1, 0.35], rayActive: [0.4, 0.9, 1, 0.9], rayDown: [1, 1, 1, 1], rayAim: [1, 1, 1, 0.18],
        stick: [0.45, 1, 0.6, 0.9], stickIdle: [0.8, 0.85, 0.9, 0.6],
    }
    function collectShapes(mode) {
        meshes.sphere.n = 0
        meshes.cylinder.n = 0
        const dominant = settings.leftHanded ? "left" : "right"
        for (const side of ["left", "right"]) {
            const hand = hands[side]
            if (!hand.present) continue
            if (hand.isHand) {
                if (settings.showHands) {
                    for (const [a, c] of BONES) addSegment(jointPos(hand, a), jointPos(hand, c), 0.0042, COLORS.bone)
                    for (let i = 0; i < JOINTS; i++) {
                        let color = COLORS.joint
                        if (i === TIP.index && hand.pinch.index) color = side === dominant ? COLORS.fire : COLORS.stick
                        else if (i === TIP.middle && hand.pinch.middle) color = side === dominant ? COLORS.field : COLORS.gun
                        else if (i === TIP.ring && hand.pinch.ring) color = COLORS.gun
                        else if (i === TIP.thumb && (hand.pinch.index || hand.pinch.middle || hand.pinch.ring)) color = [1, 1, 1, 1]
                        addSphere(jointPos(hand, i), Math.max(0.005, hand.radii[i] * 0.85), color)
                    }
                }
                if (hand.joystick) { //the pinch joystick
                    const s = hand.joystick.state
                    const isMoving = s.left || s.right || s.up || s.down
                    addSphere(hand.joystick.anchor, 0.012, COLORS.stickIdle)
                    addSegment(hand.joystick.anchor, hand.pinchPoint, 0.003, isMoving ? COLORS.stick : COLORS.stickIdle)
                    addSphere(hand.pinchPoint, 0.009, isMoving ? COLORS.stick : COLORS.stickIdle)
                    const right = [screen.frame[0], screen.frame[1], screen.frame[2]]
                    const a = hand.joystick.anchor
                    for (const [dir, on] of [[right, s.right], [V3.scale(right, -1), s.left], [[0, 1, 0], s.up], [[0, -1, 0], s.down]]) {
                        const reach = dir[1] ? 0.038 : 0.024
                        addSphere(V3.add(a, V3.scale(dir, reach)), 0.004, on ? COLORS.stick : [0.6, 0.65, 0.7, 0.5])
                    }
                }
            } else if (hand.grip) { //a simple stand in for a Touch controller
                const g = hand.grip
                const p = [g[12], g[13], g[14]]
                const fwd = V3.norm([-g[8], -g[9], -g[10]])
                const isFire = side === dominant ? pressed(hand, 0) : false
                addSegment(V3.add(p, V3.scale(fwd, 0.05)), V3.add(p, V3.scale(fwd, -0.05)), 0.018, isFire ? COLORS.fire : [0.25, 0.28, 0.32, 1])
                addSphere(V3.add(p, V3.scale(fwd, -0.05)), 0.026, [0.2, 0.22, 0.26, 1])
            }
        }
        for (const hit of pointerHits) {
            if (hit.kind === "ray") {
                if (hit.aim && !settings.showAimRay) {
                    addSphere(hit.end, 0.01, [1, 1, 1, 0.7])
                    continue
                }
                const color = hit.down ? COLORS.rayDown : hit.active ? COLORS.rayActive : hit.aim ? COLORS.rayAim : hit.faint ? [0.7, 0.8, 0.9, 0.15] : COLORS.ray
                addSegment(hit.o, hit.end, hit.aim ? 0.0018 : 0.0025, color)
                addSphere(hit.end, hit.aim ? 0.012 : 0.008, hit.aim ? [1, 1, 1, 0.75] : color)
            } else if (hit.kind === "poke") {
                const near = Math.max(0, Math.min(1, 1 - hit.depth / 0.06))
                const p = M4.point(hit.panel.matrix, [0, 0, 0])
                const n = V3.norm(M4.dir(hit.panel.matrix, [0, 0, 1]))
                const onSurface = V3.sub(hit.point, V3.scale(n, V3.dot(V3.sub(hit.point, p), n) - 0.002))
                addSphere(onSurface, 0.004 + 0.006 * near, [0.5, 0.95, 1, 0.4 + 0.6 * near])
            }
        }
    }

    function drawTextured(vp, mesh, model, texture, alpha, uvScaleV = 1, bg = [0, 0, 0, 0], ov1 = [0, 0, 0, 0], ov2 = [0, 0, 0, 0]) {
        const u = programs.tex.uniforms
        gl.uniform2f(u.uUVScale, 1, uvScaleV)
        gl.uniformMatrix4fv(u.uMVP, false, M4.mul(vp, model))
        gl.uniform4fv(u.uBg, bg)
        gl.uniform4fv(u.uOv1, ov1)
        gl.uniform4fv(u.uOv2, ov2)
        gl.uniform1f(u.uAlpha, alpha)
        gl.bindTexture(gl.TEXTURE_2D, texture.texture)
        gl.bindVertexArray(mesh.vao)
        gl.drawElements(gl.TRIANGLES, mesh.count, gl.UNSIGNED_SHORT, 0)
    }
    function drawInstances(vp, mesh) {
        if (!mesh.n) return
        gl.uniformMatrix4fv(programs.solid.uniforms.uVP, false, vp)
        gl.bindVertexArray(mesh.vao)
        gl.bindBuffer(gl.ARRAY_BUFFER, mesh.instanceBuffer)
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, mesh.data, 0, mesh.n * INSTANCE_FLOATS)
        gl.drawElementsInstanced(gl.TRIANGLES, mesh.count, gl.UNSIGNED_SHORT, 0, mesh.n)
    }

    function render(frame, viewerPose, mode) {
        const isAR = sessionMode === "immersive-ar"
        collectShapes(mode)
        const background = parseColor(getComputedStyle(document.body).backgroundColor)
        background[3] = 1
        const fade = overlayColor("fade-out")
        const dmg = overlayColor("dmg")
        const dimmed = mode !== "play" && mode !== "title" ? 0.9 : 1
        const screenModel = screen.frame
        const panelList = []
        if (hudLeft.visible && hudLeft.texture) panelList.push(hudLeft)
        if (hudRight.visible && hudRight.texture) panelList.push(hudRight)
        if (menuPanel.visible && menuPanel.texture) panelList.push(menuPanel)
        if (wristPanel.visible && wristPanel.texture) panelList.push(wristPanel)
        const panelModels = panelList.map(panel => panel.drawMatrix())

        gl.bindFramebuffer(gl.FRAMEBUFFER, glLayer.framebuffer)
        if (isAR) gl.clearColor(0, 0, 0, 0)
        else gl.clearColor(0.035, 0.04, 0.055, 1)
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
        gl.enable(gl.DEPTH_TEST)
        gl.depthFunc(gl.LEQUAL)
        gl.disable(gl.CULL_FACE)

        for (const view of viewerPose.views) {
            const viewport = glLayer.getViewport(view)
            gl.viewport(viewport.x, viewport.y, viewport.width, viewport.height)
            const vp = M4.mul(view.projectionMatrix, view.transform.inverse.matrix)

            if (!isAR) {
                gl.disable(gl.BLEND)
                gl.useProgram(programs.floor.program)
                gl.uniformMatrix4fv(programs.floor.uniforms.uVP, false, vp)
                gl.uniform3f(programs.floor.uniforms.uCenter, screen.frame[12], 0, screen.frame[14])
                gl.bindVertexArray(meshes.floor.vao)
                gl.drawArrays(gl.TRIANGLES, 0, meshes.floor.count)
            }

            gl.useProgram(programs.tex.program)
            gl.activeTexture(gl.TEXTURE0)
            gl.uniform1i(programs.tex.uniforms.uTex, 0)
            gl.disable(gl.BLEND)
            if (gameTextureReady) drawTextured(vp, screen.mesh, screenModel, screen.texture, 1, 1, background, fade, dmg[3] ? dmg : (dimmed < 1 ? [0, 0, 0, 1 - dimmed] : dmg))

            gl.enable(gl.BLEND)
            gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA)
            panelList.forEach((panel, i) => drawTextured(vp, meshes.quad, panelModels[i], panel.texture, panel.alpha, panel.crop))

            gl.useProgram(programs.solid.program)
            drawInstances(vp, meshes.cylinder)
            drawInstances(vp, meshes.sphere)
        }
        gl.bindVertexArray(null)
    }

    //draw a mode's menu onto a fresh canvas without a headset, used by tests
    function preview(mode = getMode()) {
        const spec = menuSpec(mode)
        if (!spec) return null
        const panel = new Panel(1200, 900, 0.68)
        drawMenu(panel, spec)
        return { canvas: panel.canvas, crop: panel.crop, buttons: panel.buttons.map(button => button.id), spec }
    }

    //**********************************************************************
    // page buttons
    //**********************************************************************
    let buttonBox = null
    const support = { vr: false, ar: false }
    function updateButtons() {
        if (!buttonBox) return
        buttonBox.style.display = (support.vr || support.ar) && !session ? "flex" : "none"
        buttonBox.querySelector("#xr-enter-vr").style.display = support.vr ? "block" : "none"
        buttonBox.querySelector("#xr-enter-ar").style.display = support.ar ? "block" : "none"
    }
    function showError(error) {
        console.error(error)
        const note = buttonBox && buttonBox.querySelector("#xr-note")
        if (note) {
            note.textContent = "could not start: " + (error && error.message ? error.message : error)
            note.style.display = "block"
        }
    }
    async function setupPage() {
        const style = document.createElement("style")
        style.textContent = `
            #xr-buttons { position: fixed; right: 14px; bottom: 14px; z-index: 1000; display: none; flex-direction: column; align-items: flex-end; gap: 8px; font-family: Arial, sans-serif; }
            #xr-buttons button { font: bold 22px Arial, sans-serif; padding: 10px 18px; border-radius: 10px; border: 2px solid #333; background: #fff; color: #333; cursor: pointer; }
            #xr-buttons button:hover { background: #333; color: #fff; }
            #xr-note { display: none; max-width: 320px; font-size: 14px; color: #a33; background: rgba(255,255,255,0.9); padding: 6px 8px; border-radius: 6px; }
            body:not(.xr-title) #xr-buttons { opacity: 0.35; }
            body:not(.xr-title) #xr-buttons:hover { opacity: 1; }`
        document.head.appendChild(style)
        buttonBox = document.createElement("div")
        buttonBox.id = "xr-buttons"
        buttonBox.innerHTML = `<button id="xr-enter-vr" title="play on a curved screen in VR, hand tracking and controllers work">enter VR</button><button id="xr-enter-ar" title="play on a screen floating in your room">passthrough</button><div id="xr-note"></div>`
        document.body.appendChild(buttonBox)
        buttonBox.querySelector("#xr-enter-vr").addEventListener("click", event => { event.stopPropagation(); start("immersive-vr").catch(showError) })
        buttonBox.querySelector("#xr-enter-ar").addEventListener("click", event => { event.stopPropagation(); start("immersive-ar").catch(showError) })
        for (const type of ["mousedown", "mouseup"]) buttonBox.addEventListener(type, event => event.stopPropagation()) //clicking the button must not fire the gun
        setInterval(() => { //dim the buttons during a run
            document.body.classList.toggle("xr-title", typeof simulation !== "undefined" && simulation.onTitlePage)
        }, 500)
        if (navigator.xr && navigator.xr.isSessionSupported) {
            try { support.vr = await navigator.xr.isSessionSupported("immersive-vr") } catch (error) { }
            try { support.ar = await navigator.xr.isSessionSupported("immersive-ar") } catch (error) { }
            navigator.xr.addEventListener?.("devicechange", async () => {
                try { support.vr = await navigator.xr.isSessionSupported("immersive-vr") } catch (error) { }
                updateButtons()
            })
        }
        updateButtons()
    }
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", setupPage)
    else setupPage()

    //the game rebuilds its menus in place and toggles options with classes and aria attributes, watch for both
    const menuObserver = new MutationObserver(() => { chooseDirty = true })
    for (const id of ["choose-grid", "level-pool"]) {
        const el = $(id)
        if (el) menuObserver.observe(el, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["class", "style", "disabled", "hidden", "aria-checked", "aria-pressed", "aria-selected", "aria-current", "aria-valuenow"] })
    }

    return { start, stop, settings, get session() { return session }, hands, screen, getMode, debug: { panels: () => ({ menuPanel, wristPanel, hudLeft, hudRight }), M4, stats, menuSpec, readMenu, ui, preview, overlayColor } }
})();
