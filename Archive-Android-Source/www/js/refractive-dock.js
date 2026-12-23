/* Integrated Refractive Glass Tab Bar. Original MIT notice and Liquidum attribution are retained below. */
(() => {
"use strict";
/*
 * Refractive Glass Tab Bar
 * A tab bar whose selection lifts into a lens under the pointer, drawn with
 * WebGL2 so it refracts the same in every browser.
 *
 * MIT License
 *
 * Copyright (c) 2026 Mert Ercelik
 *
 * Motion and optics based on Liquidum, https://github.com/mohamedalsamrai/liquidum
 * Copyright (c) 2026 Mohammed AL-Samarraie
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

const INSET = 4; // gap between the bar and the resting pill
const OUTSET = 8; // how far the lifted lens outgrows the pill

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

const soften = (value, knee, limit) => {
  const over = Math.abs(value) - knee;
  if (over <= 0) return value;
  const room = limit - knee;
  return Math.sign(value) * (knee + room * Math.tanh(over / room));
};

const eased = (response, damping) => ({
  w: (2 * Math.PI) / response,
  z: damping,
});
const physical = (stiffness, damping) => ({
  w: Math.sqrt(stiffness),
  z: damping / (2 * Math.sqrt(stiffness)),
});

const SWELL = physical(541.54208, 29.088821);
const UNSWELL = physical(304.61742, 20.943951);
const LIFT = physical(631.654682, 50.265482);
const SOFT = physical(157.91367, 25.132741);
const STRETCH = eased(0.314, 1);
const CATCH_UP = eased(0.405, 0.85);
const PRESS_RISE = eased(0.181, 0.865);
const PRESS_FALL = eased(0.499, 1);
const SPREAD = eased(0.53, 0.96);
const FLEX = eased(0.314, 1.15);

/** A damped oscillator stepped with its exact solution, at any frame rate. */
class Spring {
  velocity = 0;

  constructor(config, value = 0, tolerance = 1e-3) {
    this.config = config;
    this.value = value;
    this.target = value;
    this.tolerance = tolerance;
  }

  get settled() {
    return (
      Math.abs(this.value - this.target) <= this.tolerance &&
      Math.abs(this.velocity) <= this.tolerance * 10
    );
  }

  step(dt) {
    if (this.settled) {
      this.value = this.target;
      this.velocity = 0;
      return;
    }
    const { w, z } = this.config;
    const x = this.value - this.target;
    const v = this.velocity;
    const decay = Math.exp(-z * w * dt);
    let cos = 1;
    let sin = dt;
    let sign = 0;
    if (Math.abs(z - 1) > 1e-4) {
      const rate = w * Math.sqrt(Math.abs(1 - z * z));
      sign = z < 1 ? -rate * rate : rate * rate;
      cos = z < 1 ? Math.cos(rate * dt) : Math.cosh(rate * dt);
      sin = (z < 1 ? Math.sin(rate * dt) : Math.sinh(rate * dt)) / rate;
    }
    const b = v + z * w * x;
    const offset = decay * (x * cos + b * sin);
    this.value = this.target + offset;
    this.velocity = decay * (b * cos + sign * x * sin) - z * w * offset;
  }
}

const PRESSED_SCALE = 1.0355;
const LIFT_DELAY = 0.015;
const CATCH_UP_DELAY = 0.024;
const HANG_TIME = 0.22;
const TOP_SPEED = 2000; // px/s a fling can carry
const OVERSHOOT = 12; // px the lens can pass the last tab by

/**
 * The bar swells and stretches under the finger. The selection lifts into a
 * lens that follows it, flexing like a soft body as it speeds up.
 */
class TabPhysics {
  width = 0;
  height = 0;
  count = 1;
  selected = 0;
  still = false;

  now = 0;
  touch = null;
  start = null;
  startTab = 0;
  leftStart = false;
  pressTime = 0;
  hangUntil = 0;
  anchor = 0;
  anchorVelocity = 0;
  history = [];
  light = { x: 0, y: 0 };
  smoothed = 0;
  kicked = 0;

  swell = new Spring(SWELL, 1, 1e-5);
  stretch = new Spring(STRETCH, 0, 1e-6);
  offset = new Spring(CATCH_UP, 0, 0.02);
  lift = new Spring(LIFT, 0, 1e-4);
  growth = new Spring(LIFT, 0, 1e-4);
  press = new Spring(PRESS_RISE);
  spread = new Spring(SPREAD);
  flex = new Spring(SOFT, 0, 1e-5);
  flexX = new Spring(FLEX, 1, 1e-5);
  flexY = new Spring(FLEX, 1, 1e-5);
  shift = new Spring(FLEX);
  springs = Object.values(this).filter((value) => value instanceof Spring);

  resize(width, height, count) {
    Object.assign(this, { width, height, count });
    if (!this.touch) this.anchor = this.center(this.selected);
  }

  get pillWidth() {
    return (this.width - 2 * INSET) / this.count;
  }

  center(index) {
    return INSET + this.pillWidth * (index + 0.5);
  }

  nearest(x) {
    return clamp(Math.floor((x - INSET) / this.pillWidth), 0, this.count - 1);
  }

  within(x) {
    return clamp(x, this.center(0), this.center(this.count - 1));
  }

  /** Lets a flung lens press past the ends a little, never off the bar. */
  yielding(x) {
    const end = this.within(x);
    return end + OVERSHOOT * Math.tanh((x - end) / OVERSHOOT);
  }

  get platter() {
    const stretch = this.stretch.value;
    return {
      scaleX: this.swell.value * (1 + Math.abs(stretch)),
      scaleY: this.swell.value / (1 + Math.abs(stretch)),
      drift: 1.075 * stretch * this.width,
    };
  }

  toPlatter({ x, y }) {
    const { scaleX, scaleY, drift } = this.platter;
    return {
      x: this.width / 2 + (x - this.width / 2 - drift) / scaleX,
      y: this.height / 2 + (y - this.height / 2) / scaleY,
    };
  }

  get lensAnchor() {
    return this.touch ? this.within(this.toPlatter(this.touch).x) : this.anchor;
  }

  get lensX() {
    return this.lensAnchor + this.offset.value;
  }

  get lensVelocity() {
    return (this.touch ? this.anchorVelocity : 0) + this.offset.velocity;
  }

  get lens() {
    const side = 2 * OUTSET * Math.max(this.growth.value, -0.25);
    return {
      x: this.yielding(this.lensX + this.shift.value),
      width: (this.pillWidth + side) * this.flexX.value,
      height: (this.height - 2 * INSET + side) * this.flexY.value,
    };
  }

  get glow() {
    const spread = Math.max(0, this.spread.value);
    const peak = 1 - Math.exp(-((1 + spread) ** 2) / 2);
    return {
      ...this.toPlatter(this.light),
      size: (6 * 46.5 * (1 + spread)) / Math.sqrt(2 * peak),
      opacity:
        0.2845 *
        peak *
        clamp(this.press.value, 0, 1) *
        (1 - Math.min(1, spread) / 2),
    };
  }

  get active() {
    return (
      this.now < this.hangUntil ||
      (this.touch && this.now - this.pressTime < 0.1) ||
      Math.abs(this.anchorVelocity) > 1 ||
      this.springs.some((spring) => !spring.settled)
    );
  }

  /** Time spent at rest does not count as motion. */
  resume(time) {
    if (!this.active) this.now = time;
  }

  /** Changes what the lens is anchored to without moving it. */
  rebase(change) {
    const { lensX, lensVelocity } = this;
    change();
    this.offset.value = lensX - this.lensAnchor;
    this.offset.velocity = lensVelocity;
  }

  down(point, time) {
    this.resume(time);
    this.rebase(() => {
      this.touch = this.start = this.light = point;
      this.anchorVelocity = 0;
      this.history = [];
    });
    this.pressTime = time;
    this.hangUntil = 0;
    this.startTab = this.nearest(this.within(point.x));
    this.leftStart = false;
    this.spread.value = this.spread.velocity = 0;
  }

  move(point, time) {
    this.resume(time);
    this.touch = this.light = point;
  }

  up(time) {
    this.selected = this.nearest(this.lensAnchor);
    const tapped = time - this.pressTime < HANG_TIME;
    this.cancel(time);
    this.hangUntil = tapped ? time + HANG_TIME : time;
  }

  cancel(time) {
    this.resume(time);
    this.rebase(() => {
      this.touch = null;
      this.anchor = this.center(this.selected);
      this.anchorVelocity = 0;
    });
  }

  select(index, time) {
    if (index === this.selected || this.touch) return;
    this.resume(time);
    this.selected = index;
    this.rebase(() => {
      this.anchor = this.center(index);
    });
    this.hangUntil = time + HANG_TIME;
  }

  tick(time) {
    let t = Math.max(this.now, time - 0.1);
    const stops = [LIFT_DELAY, CATCH_UP_DELAY]
      .map((delay) => this.pressTime + delay)
      .filter((stop) => this.touch && stop > t && stop < time);

    for (const stop of [...stops, time]) {
      if (stop > t) this.advance(t, stop - t);
      t = stop;
    }
    this.now = time;

    if (this.touch) {
      this.history.push([time, this.lensAnchor]);
      while (this.history.length > 2 && time - this.history[0][0] > 0.05) {
        this.history.shift();
      }
      this.anchorVelocity = clamp(slope(this.history), -TOP_SPEED, TOP_SPEED);
    }
    return this.active;
  }

  advance(t, dt) {
    const { touch, still } = this;
    const since = t - this.pressTime;
    const hanging = !touch && t < this.hangUntil;

    let stretch = 0;
    if (touch && !still) {
      const moved = touch.x - this.start.x;
      const outside = Math.max(-touch.x, touch.x - this.width, 0);
      const side = Math.sign(moved) || (touch.x < this.width / 2 ? -1 : 1);
      stretch = side * (2.77e-5 * Math.abs(moved) + 8.2e-5 * outside);
    }
    this.stretch.config = touch ? STRETCH : UNSWELL;
    // Limited, so a far pull cannot carry the bar off its canvas.
    this.stretch.target = soften(stretch, 0.06, 0.1);
    this.swell.config = touch ? SWELL : UNSWELL;
    this.swell.target = touch && !still ? PRESSED_SCALE : 1;

    if (!still && (hanging || (touch && since >= LIFT_DELAY))) {
      this.lift.target = 1;
    } else if (!touch) {
      this.lift.target = 0;
    }
    this.growth.config = hanging ? SOFT : LIFT;
    this.growth.target = this.lift.target;

    if (touch && this.nearest(this.lensX) !== this.startTab) {
      this.leftStart = true;
    }
    this.press.config = touch ? PRESS_RISE : PRESS_FALL;
    this.press.target = touch ? 1 : 0;
    this.spread.target = touch ? Number(this.leftStart) : 3;

    // Stretches along the motion and fades with it, so turning round or
    // stopping never flips the lens from narrow to wide.
    const flex = soften(this.flex.value, 0.3, 0.46);
    const shape = flex * Math.tanh(this.smoothed / 400);
    this.flexX.target = 1 + 0.6 * shape;
    this.flexY.target =
      shape < 0
        ? 1 + 0.28 * Math.tanh(-shape / 0.28)
        : 1 - soften(shape, 0.3, 0.4);
    this.shift.target = -14.8 * flex;

    const waiting = touch && since < CATCH_UP_DELAY;
    const slices = Math.ceil(dt / 0.004);
    const h = dt / slices;
    for (let i = 0; i < slices; i++) {
      for (const spring of this.springs) {
        if (!waiting || spring !== this.offset) spring.step(h);
      }
      this.smoothed +=
        (this.lensVelocity - this.smoothed) * (1 - Math.exp(-h / 0.02));
      if (!still) this.flex.velocity += 0.0173 * (this.smoothed - this.kicked);
      this.kicked = this.smoothed;
    }
  }
}

function slope(samples) {
  const mean = (axis) =>
    samples.reduce((sum, sample) => sum + sample[axis], 0) / samples.length;
  const meanT = mean(0);
  const meanX = mean(1);
  let covariance = 0;
  let variance = 0;
  for (const [t, x] of samples) {
    covariance += (t - meanT) * (x - meanX);
    variance += (t - meanT) ** 2;
  }
  return variance && covariance / variance;
}

/** Folds of colour: centre, radius, then shades from deep to the lit edge. */
const DARK_FOLDS = [
  [951, 237, 1380, "#0a1a4a", "#1440a8", "#3f86ff"],
  [858, 419, 1210, "#0b2a6b", "#1b62d6", "#6cb4ff"],
  [733, 573, 1070, "#123a86", "#3f8fe6", "#bfe2ff"],
  [582, 693, 947, "#7a2a1c", "#e0653a", "#ffd0a6"],
  [413, 777, 830, "#5a1420", "#c93a3c", "#ff9a78"],
  [236, 822, 690, "#2a0c2e", "#7c1f52", "#e2607c"],
  [58, 828, 520, "#0c0a24", "#2a1650", "#7a3f9a"],
];
const LIGHT_FOLDS = [
  [951, 237, 1380, "#adc9f2", "#d8e6fb", "#ffffff"],
  [858, 419, 1210, "#a9c8f3", "#dceaff", "#ffffff"],
  [733, 573, 1070, "#a8d1ef", "#dbeeff", "#ffffff"],
  [582, 693, 947, "#e7cdbb", "#f4e3d6", "#fffaf5"],
  [413, 777, 830, "#eec9b9", "#f8e4dc", "#ffffff"],
  [236, 822, 690, "#d0c9ee", "#e7e2fa", "#ffffff"],
  [58, 828, 520, "#c4d6ef", "#e2ebf8", "#ffffff"],
];

function paintFolds(context, centerX, centerY, density) {
  const { width, height } = context.canvas;
  const dark = document.documentElement.dataset.theme === "dark";
  const folds = dark ? DARK_FOLDS : LIGHT_FOLDS;
  context.fillStyle = dark ? "#0c1421" : "#f1f4f8";
  context.fillRect(0, 0, width, height);
  for (const [x, y, radius, deep, mid, lit] of folds) {
    const reach = radius + 90;
    const at = (distance) => distance / reach;
    const fold = context.createRadialGradient(
      centerX + x * density,
      centerY + y * density,
      0,
      centerX + x * density,
      centerY + y * density,
      reach * density,
    );
    for (let i = 0; i <= 8; i++) {
      fold.addColorStop(
        at(radius - 240 + (140 * i) / 8),
        mix(deep, mid, i / 8),
      );
      fold.addColorStop(at(radius - 100 + (99 * i) / 8), mix(mid, lit, i / 8));
    }
    fold.addColorStop(at(radius), dark ? "#0006" : "#7892ba12");
    fold.addColorStop(1, "#0000");
    context.fillStyle = fold;
    context.fillRect(0, 0, width, height);
  }
}

/** In Oklab, which keeps the middle tones vivid. */
function mix(from, to, t) {
  const [a, b] = [from, to].map((hex) => {
    const [r, g, b] = [1, 3, 5].map((i) => {
      const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
      return c > 0.04045 ? ((c + 0.055) / 1.055) ** 2.4 : c / 12.92;
    });
    return [
      Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b),
      Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b),
      Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b),
    ];
  });
  const [l, m, s] = a.map((value, i) => (value + (b[i] - value) * t) ** 3);
  const rgb = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ].map((c) => {
    const v = c > 0.0031308 ? 1.055 * c ** (1 / 2.4) - 0.055 : 12.92 * c;
    return Math.round(clamp(v, 0, 1) * 255);
  });
  return `rgb(${rgb})`;
}

/**
 * Paints the tabs as masks for the shader to colour: labels and icons in red,
 * badges in green and their counts in blue.
 */
function paintTabs(context, buttons, bar, scale) {
  context.globalCompositeOperation = "source-over";
  context.textAlign = "center";
  context.textBaseline = "alphabetic";
  context.lineCap = context.lineJoin = "round";
  context.fillStyle = "#f00";
  const barRect = bar.getBoundingClientRect();
  const localBox = (rect) => ({
    left: (rect.left - barRect.left) / scale,
    top: (rect.top - barRect.top) / scale,
    width: rect.width / scale,
    height: rect.height / scale,
    right: (rect.right - barRect.left) / scale,
    bottom: (rect.bottom - barRect.top) / scale,
  });

  buttons.forEach((button) => {
    const svg = [...button.querySelectorAll("svg")].find((item) => getComputedStyle(item).display !== "none");
    if (svg) {
      const svgRect = localBox(svg.getBoundingClientRect());
      const vb = svg.viewBox && svg.viewBox.baseVal;
      const viewWidth = vb && vb.width ? vb.width : 24;
      const viewHeight = vb && vb.height ? vb.height : 24;
      context.save();
      context.translate(svgRect.left, svgRect.top);
      context.scale(svgRect.width / viewWidth, svgRect.height / viewHeight);
      const rootStroke = Number(svg.getAttribute("stroke-width")) || 1.8;
      context.strokeStyle = "#f00";
      context.fillStyle = "#f00";
      context.lineWidth = rootStroke;
      for (const shape of svg.querySelectorAll("path,rect,circle,line,polyline,polygon,ellipse")) {
        const tag = shape.tagName.toLowerCase();
        const n = (name, fallback = 0) => Number(shape.getAttribute(name) ?? fallback);
        context.beginPath();
        if (tag === "path") {
          const d = shape.getAttribute("d");
          if (d) context.stroke(new Path2D(d));
          continue;
        }
        if (tag === "rect") {
          const x = n("x"), y = n("y"), w = n("width"), h = n("height"), rx = Math.min(n("rx"), w / 2, h / 2);
          if (rx && typeof context.roundRect === "function") context.roundRect(x, y, w, h, rx);
          else context.rect(x, y, w, h);
        } else if (tag === "circle") {
          context.arc(n("cx"), n("cy"), n("r"), 0, Math.PI * 2);
        } else if (tag === "ellipse") {
          context.ellipse(n("cx"), n("cy"), n("rx"), n("ry"), 0, 0, Math.PI * 2);
        } else if (tag === "line") {
          context.moveTo(n("x1"), n("y1")); context.lineTo(n("x2"), n("y2"));
        } else if (tag === "polyline" || tag === "polygon") {
          const points = (shape.getAttribute("points") || "").trim().split(/[ ,]+/).map(Number);
          for (let i = 0; i + 1 < points.length; i += 2) {
            if (i === 0) context.moveTo(points[i], points[i + 1]);
            else context.lineTo(points[i], points[i + 1]);
          }
          if (tag === "polygon") context.closePath();
        }
        context.stroke();
      }
      context.restore();
    }

    const label = button.querySelector("[data-glass-label]");
    if (label && getComputedStyle(label).display !== "none") {
      const r = localBox(label.getBoundingClientRect());
      const style = getComputedStyle(label);
      const fontSize = Number.parseFloat(style.fontSize) || 10.5;
      context.save();
      context.direction = "rtl";
      context.font = `${style.fontWeight || 700} ${fontSize}px ${style.fontFamily || "Tahoma, sans-serif"}`;
      context.fillStyle = "#f00";
      context.fillText(label.textContent.trim(), r.left + r.width / 2, r.bottom - Math.max(1, fontSize * 0.08));
      context.restore();
    }
  });
}

const VERTEX = `#version 300 es
void main() {
  gl_Position = vec4(vec2(gl_VertexID & 1, gl_VertexID >> 1) * 4.0 - 1.0, 0, 1);
}`;

/** Shapes and optics shared by both passes. Lengths are in the bar's pixels. */
const COMMON = `#version 300 es
precision highp float;
uniform vec4 view;    // origin, density, height to flip by
uniform vec3 platter; // stretch across and down, drift
uniform vec2 size;    // the bar
uniform vec4 lens;    // centre x, scale across and down, lift
uniform vec2 box;     // half the lens, before its scale
uniform sampler2D scene, tabs;
out vec4 result;

vec2 page() {
  vec2 at = gl_FragCoord.xy;
  if (view.w > 0.0) at.y = view.w - at.y;
  return at / view.z + view.xy;
}
vec2 toBar(vec2 p) {
  return size / 2.0 + (p - size / 2.0 - vec2(platter.z, 0)) / platter.xy;
}
vec2 toPage(vec2 p) {
  return size / 2.0 + (p - size / 2.0) * platter.xy + vec2(platter.z, 0);
}
vec4 look(vec2 p) {
  return texture(scene, (p - view.xy) * view.z / vec2(textureSize(scene, 0)));
}

// From the middle line of a capsule; its length is the distance from it.
vec2 spoke(vec2 p, vec2 half_) {
  float reach = half_.x - half_.y;
  return vec2(p.x - clamp(p.x, -reach, reach), p.y);
}
float outside(vec2 p, vec2 half_) {
  return length(spoke(p, half_)) - half_.y;
}
float cover(float distance_, float softness) {
  return clamp(0.5 - distance_ / softness, 0.0, 1.0);
}

// A rim that bends by \`amount\` at the outline, easing to nothing \`bezel\` in.
vec2 bend(vec2 p, vec2 half_, float amount, float bezel) {
  vec2 v = spoke(p, half_);
  float depth = max(half_.y - length(v), 0.0);
  float rise = 1.0 - min(depth / bezel, 1.0);
  // Half toward an ellipse's normals, so they turn all the way round.
  vec2 normal = normalize(v + 1e-5) + normalize(p / half_ + 1e-5);
  return -normalize(normal + 1e-5) * amount * (1.0 - sqrt(1.0 - rise * rise));
}

float blurred(float p, float half_, float sigma) {
  vec2 e = vec2(p + half_, p - half_) / sigma;
  e = tanh(e * (0.798 + 0.0737 * e * e)); // close to erf(x / sqrt 2)
  return (e.x - e.y) / 2.0;
}
float shadow(vec2 p, vec2 half_) {
  float contact = cover(outside(p - vec2(0, 1), half_), 4.0);
  float wide = blurred(p.x, half_.x - 18.0, 20.0) *
    blurred(p.y - 16.0, half_.y - 18.0, 20.0);
  return 1.0 - (1.0 - 0.22 * contact) * (1.0 - 0.75 * wide);
}

// A soft inner light and a hairline, brightest at two corners.
vec3 edge(vec3 color, vec2 p, vec2 half_, float strength) {
  float d = outside(p, half_);
  float glow = smoothstep(-1.0, 1.0, outside(p - 1.05, half_) - 0.5) +
    smoothstep(-1.0, 1.0, outside(p + 1.05, half_) - 0.5);
  float turn = abs(mod(degrees(atan(p.x, -p.y)) + 45.0, 180.0) - 90.0);
  float line = turn > 35.0
    ? mix(0.1, 0.62, (turn - 35.0) / 55.0)
    : mix(0.04, 0.1, turn / 35.0);
  line *= smoothstep(-1.4, -0.6, d);
  return mix(color, vec3(1), strength * min(1.0, 0.3 * glow + line));
}

vec4 tab(vec2 p, float opacity) {
  vec2 all = vec2(textureSize(scene, 0));
  vec2 own = vec2(textureSize(tabs, 0)) / 2.0;
  vec3 m = texture(tabs,
    ((p - view.xy) * view.z - (all - own) / 2.0) / own).rgb;
  vec4 badge = vec4(mix(vec3(0.961, 0.22, 0.22), vec3(1), m.b), 1) * m.g;
  return badge + vec4(m.r * opacity) * (1.0 - m.g);
}
`;

const BAR = `${COMMON}
uniform vec4 light; // the glow under the finger: centre, spread, opacity
uniform float press;

vec3 frosted(vec2 p) {
  float depth = min(-outside(p - size / 2.0, size / 2.0) / 31.0, 1.0);
  float weight = 0.46 + 0.54 * smoothstep(0.0, 1.0, depth);
  vec2 at = toPage(p);
  vec3 blur = vec3(0);
  float total = 0.0;
  for (float i = 0.5; i < 16.0; i++) {
    float r = sqrt(i / 16.0) * 2.2;
    float w = exp(-r * r / 2.0);
    float a = i * 2.39996;
    vec2 uv = (at + vec2(cos(a), sin(a)) * r * 3.0 - view.xy) * view.z;
    blur += w * textureLod(scene, uv / vec2(textureSize(scene, 0)),
      log2(1.5 * view.z)).rgb;
    total += w;
  }
  return mix(look(at).rgb, blur / total, weight);
}

void main() {
  vec2 at = page();
  vec2 p = toBar(at);
  vec2 q = p - size / 2.0;
  vec2 half_ = size / 2.0;
  float pixel = 1.0 / view.z;
  float d = outside(q, half_);
  result = vec4(look(at).rgb * (1.0 - 0.3 * shadow(q, half_)), 1);
  if (d > 2.0) return;

  vec3 glass = frosted(p + bend(q, half_, 49.6, 15.5)) * 0.6 + 0.1;
  glass = edge(glass * 0.71, q, half_, 1.0);
  glass = mix(glass, vec3(1), 0.042 * press);
  vec2 g = (p - light.xy) / light.z;
  glass = mix(glass, vec3(1), light.w * exp(-dot(g, g) / 2.0));

  vec2 l = (p - vec2(lens.x, half_.y)) / lens.yz;
  vec4 label = tab(p, 0.6) * (1.0 - cover(outside(l, box), pixel));
  glass = label.rgb + glass * (1.0 - label.a);
  result.rgb = mix(result.rgb, glass, cover(d, pixel));
}`;

const LENS = `${COMMON}
uniform float cell;

vec3 through(vec2 l) {
  float lift = lens.w;
  vec2 middle = vec2(lens.x, size.y / 2.0);

  vec2 a = l + bend(l, box, 17.5 * min(1.0, lift * 4.0), 7.0);
  a += bend(a, box, -9.0 * lift, box.y);
  vec3 under = look(toPage(middle + a * lens.yz)).rgb;
  under = mix(under, vec3(1), 0.135 * (1.0 - lift));

  vec2 b = l + bend(l, box, 17.5 * lift, 14.0);
  b += bend(b, box, 17.5 * lift, 11.2);
  vec2 p = middle + b * lens.yz;
  float index = floor((clamp(p.x, 4.0, size.x - 4.01) - 4.0) / cell);
  vec2 center = vec2(4.0 + cell * (index + 0.5), size.y / 2.0);
  vec4 label = tab(center + (p - center) / (1.0 + 0.16 * lift), 1.0);
  return label.rgb + under * (1.0 - label.a);
}

void main() {
  vec2 at = page();
  vec2 l = (toBar(at) - vec2(lens.x, size.y / 2.0)) / lens.yz;
  float d = outside(l, box);
  float alpha = cover(d, 1.0 / view.z);
  if (alpha <= 0.001) { result = vec4(0.0); return; }
  float rim = min(1.0, lens.w * 4.0);
  vec3 under = look(at).rgb * (1.0 - rim * shadow(l, box));

  // Red parts toward one side, blue toward the other and green stays between.
  vec2 u = l / box;
  vec2 part = vec2(dot(u, vec2(-1.499, 5.925)), dot(u, vec2(2.235, 0.706)));
  part *= rim * clamp(1.0 + d / 14.0, 0.0, 1.0);
  vec3 glass = vec3(0);
  vec3 total = vec3(0);
  for (float i = 0.0; i < 13.0; i++) {
    float t = i / 6.0 - 1.0;
    vec3 w = vec3(max(t, 0.0), 1.0 - abs(t), max(-t, 0.0));
    glass += w * through(l + part * t);
    total += w;
  }
  glass /= total;
  glass = mix(vec3(dot(glass, vec3(0.213, 0.715, 0.072))), glass, 1.2);
  glass = edge(glass, l, box, rim);
  glass = clamp(glass, 0.0, 1.0);
  vec3 finalColor = mix(under, glass, alpha);
  // Premultiplied alpha keeps the lens edge clean over the existing interface.
  result = vec4(finalColor * alpha, alpha);
}`;

/** Room around the bar for its stretch, the lens and the shadows. */
const MARGIN = { x: 120, top: 28, bottom: 60 };

class Renderer {
  constructor(canvas, backdrop, bar, refresh) {
    Object.assign(this, {canvas, bar, page: null, images: []});
    this.buttons = [...bar.querySelector(".row").children].reverse();

    // Keep the native CSS lens on devices where the GPU cost is not justified.
    // This avoids allocating canvases, textures, shaders, and a WebGL context.
    const connection = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
    const nativeOnly = document.documentElement.classList.contains("performance-mode") ||
      document.documentElement.classList.contains("native-hdd-mode") ||
      Boolean(connection?.saveData) ||
      matchMedia("(prefers-reduced-transparency: reduce), (forced-colors: active)").matches;
    if (nativeOnly) {
      this.gl = null;
      this.nativeOnly = true;
      return;
    }

    this.page = backdrop.getContext("2d", { alpha: false });
    this.images = [0, 1].map(() => document.createElement("canvas").getContext("2d"));
    this.gl = canvas.getContext("webgl2", { antialias: false, depth: false });
    if (!this.gl) return;

    canvas.addEventListener("webglcontextlost", (event) => {
      event.preventDefault();
      bar.classList.remove("drawn");
    });
    canvas.addEventListener("webglcontextrestored", () => {
      this.start();
      refresh();
    });
    try {
      this.start();
    } catch (error) {
      console.error(error);
      this.gl = null;
    }
  }

  start() {
    const { gl } = this;
    this.programs = [BAR, LENS].map((source) => this.compile(source));
    const { LINEAR, LINEAR_MIPMAP_LINEAR } = gl;
    // The backdrop, the tabs and the finished bar.
    [LINEAR_MIPMAP_LINEAR, LINEAR_MIPMAP_LINEAR, LINEAR].forEach(
      (filter, unit) => {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      },
    );
    this.target = gl.createFramebuffer();
  }

  compile(source) {
    const { gl } = this;
    const program = gl.createProgram();
    for (const [type, text] of [
      [gl.VERTEX_SHADER, VERTEX],
      [gl.FRAGMENT_SHADER, source],
    ]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, text);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        const detail = gl.getShaderInfoLog(shader) || "Unknown WebGL shader compilation error";
        gl.deleteShader(shader);
        gl.deleteProgram(program);
        throw new Error(detail);
      }
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(program));
    }
    const at = (name) => gl.getUniformLocation(program, name);
    const [platter, lens, light, press] = [
      "platter",
      "lens",
      "light",
      "press",
    ].map(at);
    return { program, at, platter, lens, light, press };
  }

  resize() {
    const { gl, bar, page, canvas, images } = this;
    const rect = bar.getBoundingClientRect();
    const width = bar.offsetWidth;
    const height = bar.offsetHeight;
    if (!width) return;
    const scale = rect.width / width;
    const isMobileViewport = matchMedia("(max-width: 719px), (pointer: coarse)").matches;
    const rawRatio = Math.min(devicePixelRatio || 1, isMobileViewport ? 1.5 : 2);
    const maxTexture = gl ? gl.getParameter(gl.MAX_TEXTURE_SIZE) : 16384;
    // Keep native DPR whenever it fits. The limit includes the 2x tab-mask texture,
    // which is the largest WebGL allocation in this renderer.
    const largestDockTexture = Math.max(
      width + 2 * MARGIN.x,
      2 * (width + 16),
      2 * (height + MARGIN.top + MARGIN.bottom),
    );
    const dockRatioLimit = maxTexture / Math.max(1, largestDockTexture * scale);
    const pageRatio = Math.min(
      rawRatio,
      maxTexture / Math.max(1, innerWidth),
      maxTexture / Math.max(1, innerHeight),
      dockRatioLimit,
    );
    const ratio = pageRatio;

    page.canvas.width = Math.round(innerWidth * pageRatio);
    page.canvas.height = Math.round(innerHeight * pageRatio);
    page.canvas.style.width = `${innerWidth}px`;
    page.canvas.style.height = `${innerHeight}px`;
    const middle = [innerWidth / 2, innerHeight / 2];
    paintFolds(page, middle[0] * ratio, middle[1] * ratio, scale * ratio);
    if (!gl) return;

    // Whole screen pixels, so what does not move stays sharp.
    const density = scale * ratio;
    const even = (value) => 2 * Math.ceil(value / 2);
    const left = Math.floor((rect.left - MARGIN.x * scale) * ratio);
    const top = Math.floor((rect.top - MARGIN.top * scale) * ratio);
    canvas.width = even((width + 2 * MARGIN.x) * density);
    canvas.height = even((height + MARGIN.top + MARGIN.bottom) * density);
    canvas.style.width = `${canvas.width / ratio}px`;
    canvas.style.height = `${canvas.height / ratio}px`;
    canvas.style.translate = `${left / ratio}px ${top / ratio}px`;
    const originX = (left / ratio - rect.left) / scale;
    const originY = (top / ratio - rect.top) / scale;

    const [folds, tabs] = images;
    folds.canvas.width = canvas.width;
    folds.canvas.height = canvas.height;
    paintFolds(
      folds,
      middle[0] * ratio - left,
      middle[1] * ratio - top,
      density,
    );

    // Twice as fine, so the magnified tabs stay sharp too.
    const aside = Math.floor((MARGIN.x - 8) * density);
    tabs.canvas.width = 2 * (canvas.width - 2 * aside);
    tabs.canvas.height = 2 * canvas.height;
    tabs.fillRect(0, 0, tabs.canvas.width, tabs.canvas.height);
    tabs.scale(2 * density, 2 * density);
    tabs.translate(-originX - aside / density, -originY);
    const cell = (width - 2 * INSET) / this.buttons.length;
    paintTabs(tabs, this.buttons, bar, scale);

    images.forEach(({ canvas: image }, unit) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA8,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        image,
      );
      gl.generateMipmap(gl.TEXTURE_2D);
      image.width = image.height = 0; // frees its memory
    });
    gl.activeTexture(gl.TEXTURE2);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA8,
      canvas.width,
      canvas.height,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      null,
    );
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.target);
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      gl.getParameter(gl.TEXTURE_BINDING_2D),
      0,
    );
    gl.viewport(0, 0, canvas.width, canvas.height);

    const box = [cell + 2 * OUTSET, height - 2 * INSET + 2 * OUTSET];
    this.programs.forEach(({ program, at }, pass) => {
      gl.useProgram(program);
      gl.uniform1i(at("scene"), pass ? 2 : 0);
      gl.uniform1i(at("tabs"), 1);
      const flip = pass ? canvas.height : 0;
      gl.uniform4f(at("view"), originX, originY, density, flip);
      gl.uniform2f(at("size"), width, height);
      gl.uniform2f(at("box"), box[0] / 2, box[1] / 2);
      gl.uniform1f(at("cell"), cell);
    });
    this.box = box;
  }

  draw({ platter, glow, lens, lift, press }) {
    const { gl, box } = this;
    if (!gl || gl.isContextLost() || !box) return;
    const rise = clamp(lift.value, 0, 1);

    // Each pass ignores the values it has no use for.
    this.programs.forEach((to, pass) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, pass ? null : this.target);
      gl.useProgram(to.program);
      gl.uniform3f(to.platter, platter.scaleX, platter.scaleY, platter.drift);
      gl.uniform4f(
        to.lens,
        lens.x,
        lens.width / box[0],
        lens.height / box[1],
        rise,
      );
      gl.uniform4f(to.light, glow.x, glow.y, glow.size / 6, glow.opacity);
      gl.uniform1f(to.press, clamp(press.value, 0, 1));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    });
    // Hide the native labels only after both passes rendered successfully.
    if (!this.bar.classList.contains("drawn")) this.bar.classList.add("drawn");
  }
}

function glassTabs(bar) {
  const physics = new TabPhysics();
  const row = bar.querySelector(".row");
  const buttons = [...row.children].reverse();
  physics.selected = buttons.findIndex((button) => button.classList.contains("is-active"));
  if (physics.selected < 0) physics.selected = 0;

  let frame = 0;
  let stale = true;
  let renderer = null;
  const wake = () => {
    if (!renderer?.gl || bar.classList.contains("is-condensed") || document.hidden) return;
    frame ||= requestAnimationFrame(loop);
  };
  const refresh = () => {
    stale = true;
    if (!renderer?.gl || bar.classList.contains("is-condensed") || document.hidden) return;
    wake();
  };

  renderer = new Renderer(
    document.querySelector(".glass"),
    document.querySelector(".backdrop"),
    bar,
    refresh,
  );
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");

  function loop(time) {
    frame = 0;
    if (bar.classList.contains("is-condensed") || document.hidden) return;
    if (stale) {
      physics.resize(bar.offsetWidth, bar.offsetHeight, buttons.length);
      renderer.resize();
      stale = false;
    }
    physics.still = reduced.matches;
    const active = physics.tick(time / 1000);
    renderer.draw(physics);
    if (renderer.gl && !renderer.gl.isContextLost() && !bar.classList.contains("is-condensed") && !document.hidden) {
      document.querySelector(".glass")?.classList.add("is-visible");
      document.querySelector(".glass")?.classList.remove("is-hidden");
    }
    frame = active ? requestAnimationFrame(loop) : 0;
  }

  const mark = () => {
    buttons.forEach((button, index) => {
      if (index === physics.selected) button.dataset.glassCurrent = "true";
      else delete button.dataset.glassCurrent;
    });
    // Before the first completed WebGL draw, the native indicator remains visible by default.
    wake();
  };
  mark();

  let dockHidden = bar.classList.contains("is-condensed");
  let dockReappearWatchdog = 0;
  const glassCanvas = document.querySelector(".glass");
  const useNativeDockFallback = () => {
    // The fallback indicator/labels remain interactive while the WebGL canvas
    // is hidden, moving, resizing or recovering from a context interruption.
    bar.classList.remove("drawn");
    glassCanvas?.classList.add("is-hidden");
    glassCanvas?.classList.remove("is-visible");
  };
  if (!renderer.gl) useNativeDockFallback();
  const syncDockVisibility = () => {
    dockHidden = bar.classList.contains("is-condensed");
    clearTimeout(dockReappearWatchdog);
    if (dockHidden || document.hidden) {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      stale = true;
      useNativeDockFallback();
      return;
    }
    useNativeDockFallback();
    stale = true;
    // Keep the native fallback visible during the slide-in; WebGL takes over
    // only after the fixed dock has reached its final viewport coordinates.
    dockReappearWatchdog = setTimeout(() => {
      if (!bar.classList.contains("is-condensed") && !document.hidden) refresh();
    }, 460);
  };
  const dockClassObserver = new MutationObserver(() => {
    const hidden = bar.classList.contains("is-condensed");
    if (hidden !== dockHidden) syncDockVisibility();
  });
  dockClassObserver.observe(bar, { attributes: true, attributeFilter: ["class"] });
  bar.addEventListener("transitionend", (event) => {
    if (event.propertyName === "transform" && !bar.classList.contains("is-condensed")) {
      clearTimeout(dockReappearWatchdog);
      refresh();
    }
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      useNativeDockFallback();
    } else {
      stale = true;
      refresh();
    }
  });

  new ResizeObserver(refresh).observe(bar);
  addEventListener("resize", refresh);
  // A screen of another density may keep the window's size.
  const watchDensity = () => {
    const same = matchMedia(`(resolution: ${devicePixelRatio}dppx)`);
    const changed = () => {
      refresh();
      watchDensity();
    };
    same.addEventListener("change", changed, { once: true });
  };
  if (renderer.gl) watchDensity();

  let pointer = null;
  let origin;
  let last;
  let lost;
  let dragStartIndex = null;
  let pointerStartButton = null;
  let pendingClickButton = null;
  const now = () => performance.now() / 1000;
  const local = (event) => ({
    x: (event.clientX - origin.left) / origin.scale,
    y: (event.clientY - origin.top) / origin.scale,
  });
  const on = (type, handler) =>
    bar.addEventListener(type, (event) => {
      if (event.pointerId === pointer) handler(event);
    });
  const inView = (x, y) => x > 0 && y > 0 && x < innerWidth && y < innerHeight;
  const release = () => {
    clearTimeout(lost);
    pointer = null;
    const selectedAfterRelease = physics.nearest(physics.lensAnchor);
    physics.up(now());
    const clickIndex = dragStartIndex !== null && selectedAfterRelease !== dragStartIndex
      ? selectedAfterRelease
      : buttons.indexOf(pointerStartButton);
    pendingClickButton = buttons[clickIndex] || pointerStartButton || null;
    dragStartIndex = null;
    pointerStartButton = null;
    const expectedClickButton = pendingClickButton;
    if (expectedClickButton) {
      setTimeout(() => {
        if (pendingClickButton === expectedClickButton) pendingClickButton = null;
      }, 700);
    }
    mark();
  };

  bar.addEventListener("pointerdown", (event) => {
    if (!renderer.gl) return;
    // A Ctrl+click opens a menu, which would swallow the release.
    if (event.button !== 0 || event.ctrlKey || pointer !== null) return;
    const { left, top, width } = bar.getBoundingClientRect();
    origin = { left, top, scale: width / bar.offsetWidth };
    pointer = event.pointerId;
    last = event;
    const point = local(event);
    dragStartIndex = physics.nearest(physics.within(point.x));
    pointerStartButton = event.target.closest("button") || buttons[dragStartIndex] || null;
    pendingClickButton = null;
    bar.setPointerCapture(pointer);
    physics.down(point, now());
    wake();
  });
  on("pointermove", (event) => {
    clearTimeout(lost);
    const mouse = event.pointerType === "mouse";
    if (mouse && !event.buttons) return release();
    physics.move(local(event), now());
    wake();

    // A frame may stop hearing from a mouse that leaves it, its release
    // included, so one that falls silent on its way out counts as released.
    const { clientX: x, clientY: y } = event;
    const leaving = !inView(3 * x - 2 * last.clientX, 3 * y - 2 * last.clientY);
    if (mouse && inView(x, y) && leaving) {
      lost = setTimeout(release, 100);
    }
    last = event;
  });
  on("pointerup", release);
  on("pointercancel", () => {
    clearTimeout(lost);
    pointer = null;
    dragStartIndex = null;
    pointerStartButton = null;
    pendingClickButton = null;
    physics.cancel(now());
    wake();
  });

  // A swipe may finish over a different tab than the pointer-down target.
  // Forward that one native click to the lens-selected button without recursion.
  bar.addEventListener("click", (event) => {
    if (event.detail === 0 || !pendingClickButton) return;
    const intended = pendingClickButton;
    const clicked = event.target.closest("button");
    pendingClickButton = null;
    if (intended && clicked !== intended) {
      event.preventDefault();
      event.stopImmediatePropagation();
      intended.click();
    }
  }, true);

  // Pointers are settled above; this is for keyboards and assistive tech.
  row.addEventListener("click", (event) => {
    if (event.detail !== 0) return;
    const index = buttons.indexOf(event.target.closest("button"));
    if (index < 0) return;
    physics.select(index, now());
    mark();
  });

  const tabButtonIds = { characters: "charactersTabBtn", random: "randomVideosTabBtn", studio: "studioTabBtn" };
  const resolveTabIndex = (keyOrIndex) => {
    if (typeof keyOrIndex === "number") return keyOrIndex;
    const id = tabButtonIds[keyOrIndex];
    return id ? buttons.findIndex((btn) => btn.id === id) : -1;
  };
  const select = (keyOrIndex) => {
    const index = resolveTabIndex(keyOrIndex);
    if (!Number.isInteger(index) || index < 0 || index >= buttons.length) return;
    if (renderer.gl) physics.select(index, now());
    else physics.selected = index;
    mark();
  };
  return { select, refresh, physics, renderer };
}

function initRefractiveArchiveDock() {
  const bar = document.querySelector(".liquid-dock.tabs");
  if (!bar) return;
  try {
    const controller = glassTabs(bar);
    window.ArchiveRefractiveDock = {
      select: (key) => controller.select(key),
      refresh: () => controller.refresh(),
      returnToActive: () => controller.select(document.querySelector(".home-tab.is-active")?.id === "randomVideosTabBtn" ? "random" : document.querySelector(".home-tab.is-active")?.id === "studioTabBtn" ? "studio" : "characters"),
      get available() { return Boolean(controller.renderer?.gl); },
    };
  } catch (error) {
    console.warn("Refractive dock fell back to the native glass indicator:", error);
    bar.classList.remove("drawn");
  }
}

initRefractiveArchiveDock();

})();
