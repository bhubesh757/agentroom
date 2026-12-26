// A do-nothing WebGL2 context for jsdom: lets three.js initialise and "render" (draws nothing),
// so the scene-building and animation code runs. NOT a real browser or GPU.
const C = { VERSION: 0x1f02, SHADING_LANGUAGE_VERSION: 0x8b8c, LINK_STATUS: 0x8b82, COMPILE_STATUS: 0x8b81, ACTIVE_UNIFORMS: 0x8b86, ACTIVE_ATTRIBUTES: 0x8b89, VIEWPORT: 0x0ba2, SCISSOR_BOX: 0x0c10, FRAMEBUFFER_COMPLETE: 0x8cd5 };
function fakeGl(canvas) {
  const handles = () => ({});
  const target = {
    canvas,
    drawingBufferWidth: canvas.width || 300,
    drawingBufferHeight: canvas.height || 150,
    getParameter(p) {
      if (p === C.VERSION) return 'WebGL 2.0 (fake)';
      if (p === C.SHADING_LANGUAGE_VERSION) return 'WebGL GLSL ES 3.00 (fake)';
      if (p === C.VIEWPORT || p === C.SCISSOR_BOX) return new Int32Array([0, 0, 300, 150]);
      return 16;
    },
    getShaderPrecisionFormat: () => ({ precision: 23, rangeMin: 127, rangeMax: 127 }),
    getExtension: () => null,
    getSupportedExtensions: () => [],
    getContextAttributes: () => ({ alpha: false, antialias: true, depth: true, stencil: false, premultipliedAlpha: true, preserveDrawingBuffer: false, powerPreference: 'high-performance' }),
    getShaderParameter: () => true,
    getProgramParameter: (prog, p) => (p === C.ACTIVE_UNIFORMS || p === C.ACTIVE_ATTRIBUTES ? 0 : true),
    getShaderInfoLog: () => '',
    getProgramInfoLog: () => '',
    getUniformLocation: () => ({}),
    getAttribLocation: () => 0,
    checkFramebufferStatus: () => C.FRAMEBUFFER_COMPLETE,
    isContextLost: () => false,
    createTexture: handles, createBuffer: handles, createProgram: handles, createShader: handles, createFramebuffer: handles, createRenderbuffer: handles, createVertexArray: handles, createQuery: handles,
    getError: () => 0,
  };
  return new Proxy(target, {
    get(t, k) {
      if (k in t) return t[k];
      if (typeof k === 'string' && C[k] !== undefined) return C[k];
      if (typeof k === 'string' && /^[A-Z0-9_]+$/.test(k)) return 0x9000 + k.length;
      return () => undefined;
    },
  });
}
module.exports = function installFakeWebGL(window) {
  const orig = window.HTMLCanvasElement.prototype.getContext;
  window.HTMLCanvasElement.prototype.getContext = function getContext(kind, ...rest) {
    if (kind === 'webgl2' || kind === 'webgl') return (this.__gl ??= fakeGl(this));
    return orig ? orig.call(this, kind, ...rest) : null;
  };
  window.WebGL2RenderingContext = function WebGL2RenderingContext() {};
  window.ResizeObserver ??= class { observe() {} disconnect() {} unobserve() {} };
};
