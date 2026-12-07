import type { WallpaperScene } from "../types/winglass";

export type ArtworkScene = Extract<WallpaperScene, "arcane" | "long-night" | "torii" | "samurai">;
type View = { x: number; y: number; width: number; height: number };
type Point = readonly [number, number];
type Tone = number | CanvasGradient;
type Shape = (context: CanvasRenderingContext2D) => void;

function trace(path: string): Shape {
  const tokens = path.match(/[MLCQZ]|[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:e[-+]?\d+)?/gi) ?? [];
  return (context) => {
    context.beginPath();
    let command = "M", index = 0;
    const next = () => Number(tokens[index++]);
    while (index < tokens.length) {
      if (/^[MLCQZ]$/i.test(tokens[index])) command = tokens[index++];
      if (command === "Z") { context.closePath(); continue; }
      if (command === "M") { context.moveTo(next(), next()); command = "L"; }
      else if (command === "L") context.lineTo(next(), next());
      else if (command === "Q") context.quadraticCurveTo(next(), next(), next(), next());
      else if (command === "C") context.bezierCurveTo(next(), next(), next(), next(), next(), next());
    }
  };
}

function randomSource(seed: number) {
  return () => {
    seed = seed + 0x6d2b79f5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

const gray = (tone: number) => {
  const value = Math.round(Math.max(0, Math.min(1, tone)) * 255);
  return `rgb(${value},${value},${value})`;
};

export function paintArtwork(scene: ArtworkScene, width: number, height: number, view: View) {
  const canvas = document.createElement("canvas");
  const mask = document.createElement("canvas");
  canvas.width = mask.width = width;
  canvas.height = mask.height = height;
  const c = canvas.getContext("2d"), m = mask.getContext("2d");
  if (!c || !m) throw new Error("Canvas2D is unavailable");
  for (const context of [c, m]) {
    context.scale(width / view.width, height / view.height);
    context.translate(-view.x, -view.y);
    context.lineCap = "round";
    context.lineJoin = "round";
  }
  const rnd = randomSource({ arcane: 7013, "long-night": 1159, torii: 3917, samurai: 8261 }[scene]);
  const material = (role: number, glyph?: number) => `rgb(${role},${glyph === undefined ? 0 : glyph + 1},0)`;
  const fill = (path: Shape | string, tone: Tone, role = 0, glyph?: number) => {
    const draw = typeof path === "string" ? trace(path) : path;
    c.fillStyle = typeof tone === "number" ? gray(tone) : tone;
    m.fillStyle = material(role, glyph);
    draw(c); c.fill(); draw(m); m.fill();
  };
  const stroke = (path: Shape | string, lineWidth: number, tone: Tone, role = 0, glyph?: number) => {
    const draw = typeof path === "string" ? trace(path) : path;
    c.strokeStyle = typeof tone === "number" ? gray(tone) : tone;
    m.strokeStyle = material(role, glyph);
    c.lineWidth = m.lineWidth = lineWidth;
    draw(c); c.stroke(); draw(m); m.stroke();
  };
  const ellipse = (x: number, y: number, rx: number, ry: number, tone: Tone, role = 0, angle = 0) => {
    fill((context) => {
      context.beginPath(); context.ellipse(x, y, rx, ry, angle, 0, Math.PI * 2);
    }, tone, role);
  };
  const polygon = (points: readonly Point[], tone: Tone, role = 0, glyph?: number) => {
    fill((context) => {
      context.beginPath(); context.moveTo(...points[0]);
      for (const point of points.slice(1)) context.lineTo(...point);
      context.closePath();
    }, tone, role, glyph);
  };
  const rect = (x: number, y: number, w: number, h: number, tone: Tone, role = 0, glyph?: number) => {
    fill((context) => { context.beginPath(); context.rect(x, y, w, h); }, tone, role, glyph);
  };
  const line = (a: Point, b: Point, w: number, tone: Tone, role = 0, glyph?: number) => {
    stroke(`M${a[0]} ${a[1]}L${b[0]} ${b[1]}`, w, tone, role, glyph);
  };
  const linear = (x1: number, y1: number, x2: number, y2: number, stops: readonly [number, number][]) => {
    const g = c.createLinearGradient(x1, y1, x2, y2);
    for (const [at, tone] of stops) g.addColorStop(at, gray(tone));
    return g;
  };
  const radial = (x: number, y: number, radius: number, stops: readonly [number, number][]) => {
    const g = c.createRadialGradient(x, y, 0, x, y, radius);
    for (const [at, tone] of stops) g.addColorStop(at, gray(tone));
    return g;
  };
  const leaf = (x: number, y: number, size: number, angle: number, tone: number, role = 3) => {
    const dx = Math.cos(angle) * size, dy = Math.sin(angle) * size * 1.77;
    const nx = -Math.sin(angle) * size * .4, ny = Math.cos(angle) * size * .7;
    fill(`M${x} ${y}Q${x + dx * .5 + nx} ${y + dy * .5 + ny} ${x + dx} ${y + dy}Q${x + dx * .5 - nx} ${y + dy * .5 - ny} ${x} ${y}`, tone, role);
    if (size > .017) line([x, y], [x + dx * .85, y + dy * .85], .0018, tone + .13, role);
  };

  if (scene === "arcane") {
    rect(0, 0, 1, 1, radial(.55, .50, .64, [[0, .23], [.50, .15], [1, .075]]));
    const ring = (radius: number, tone: number, weight: number, role = 2) => {
      stroke((context) => {
        context.beginPath(); context.ellipse(.55, .49, radius, radius * 1.777, 0, 0, Math.PI * 2);
      }, weight, tone, role);
    };
    for (const [r, tone, w] of [[.25, .48, .006], [.234, .28, .003], [.214, .66, .005], [.183, .39, .005], [.174, .52, .003]] as const) ring(r, tone, w);
    for (let i = 0; i < 72; i++) {
      const a = i / 72 * Math.PI * 2;
      const r1 = i % 6 === 0 ? .216 : .228;
      line([.55 + Math.cos(a) * r1, .49 + Math.sin(a) * r1 * 1.777], [.55 + Math.cos(a) * .248, .49 + Math.sin(a) * .248 * 1.777], i % 6 === 0 ? .004 : .002, i % 6 === 0 ? .7 : .36, 2);
    }
    for (let i = 0; i < 12; i++) {
      const a = i / 12 * Math.PI * 2 + .12;
      const x = .55 + Math.cos(a) * .198, y = .49 + Math.sin(a) * .198 * 1.777;
      const h = .016;
      line([x - .008, y - h], [x + .008, y + h], .0035, .61, 2);
      line([x - .007, y + .009], [x + .008, y - .007], .0035, .52, 2);
      if (i % 3 === 0) line([x + .008, y - .007], [x + .008, y + .021], .003, .65, 2);
      ellipse(x, y - .025, .0025, .0045, .77, 6);
    }
    for (let side = 0; side < 2; side++) {
      const root = side === 0 ? .12 : .94;
      for (let branch = 0; branch < 7; branch++) {
        const y0 = .12 + branch * .13;
        const dir = side === 0 ? 1 : -1;
        stroke(`M${root - dir * .07} ${y0 + .22}Q${root + dir * .04} ${y0 + .10} ${root + dir * .13} ${y0 - .06}`, .004, .31, 3);
        for (let k = 0; k < 13; k++) {
          const t = k / 13;
          const x = root + dir * (-.04 + .15 * t), y = y0 + .17 - .20 * t;
          leaf(x, y, .017 + rnd() * .025, (side === 0 ? -.7 : -2.4) + (k % 2 ? .95 : -.75), .24 + rnd() * .38);
        }
      }
      for (let i = 0; i < 24; i++) {
        const x = side === 0 ? rnd() * .18 : .90 + rnd() * .15;
        const y = rnd();
        ellipse(x, y, .006, .0105, .49 + rnd() * .22, 3);
        for (let k = 0; k < 5; k++) {
          const a = k * Math.PI * .4;
          ellipse(x + Math.cos(a) * .008, y + Math.sin(a) * .014, .005, .008, .29 + rnd() * .19, 3);
        }
      }
    }
    const skull = "M.449 .431C.422 .380 .431 .281 .468 .235C.503 .191 .562 .183 .607 .212C.657 .244 .678 .310 .665 .389L.646 .459L.642 .514L.615 .543L.613 .638Q.578 .683 .524 .655L.496 .625L.493 .553L.463 .525Z";
    stroke(skull, .013, .12, 7);
    fill(skull, linear(.44, .29, .66, .50, [[0, .49], [.38, .84], [.67, .69], [1, .32]]), 1);
    fill("M.457 .324Q.464 .243 .522 .227Q.564 .207 .605 .242L.622 .289Q.576 .260 .534 .277Q.486 .294 .457 .355Z", .88, 1);
    fill("M.644 .305Q.670 .364 .641 .440L.624 .449L.615 .395Z", .34, 7);
    fill("M.458 .405Q.486 .366 .525 .389L.534 .428Q.514 .480 .475 .458L.454 .433Z", .085, 7);
    fill("M.568 .390Q.608 .366 .643 .405L.638 .444Q.604 .477 .574 .449L.562 .428Z", .095, 7);
    stroke("M.461 .401Q.488 .377 .517 .391M.572 .389Q.608 .376 .634 .398", .006, .76, 1);
    stroke("M.464 .448Q.488 .469 .516 .444M.581 .449Q.608 .465 .634 .441", .005, .39, 7);
    fill("M.550 .427L.533 .492Q.550 .510 .570 .490Z", .105, 7);
    line([.550, .444], [.542, .479], .004, .40, 7);
    fill("M.465 .472L.488 .466L.516 .489L.511 .514L.489 .526L.469 .511Z", .78, 1);
    fill("M.604 .487L.633 .466L.646 .478L.634 .514L.610 .529L.596 .511Z", .66, 1);
    stroke("M.481 .527Q.550 .553 .623 .526", .014, .18, 7);
    for (let i = 0; i < 9; i++) {
      const x = .496 + i * .013;
      const y = .520 + .013 * Math.sin(i / 8 * Math.PI);
      fill(`M${x} ${y}L${x + .010} ${y + .001}L${x + .010} ${y + .039}Q${x + .004} ${y + .045} ${x} ${y + .036}Z`, .70 + .13 * Math.sin(i), 1);
      line([x + .011, y + .006], [x + .011, y + .032], .0024, .18, 7);
    }
    stroke("M.491 .559L.504 .611Q.554 .653 .604 .615L.621 .560", .016, .57, 1);
    stroke("M.513 .608Q.555 .631 .597 .607", .005, .83, 1);
    stroke("M.550 .218L.540 .248L.551 .263L.538 .288L.549 .315L.542 .340M.546 .279L.577 .282L.595 .296M.542 .340L.518 .353L.495 .347M.472 .299L.491 .311L.503 .331", .003, .30, 7);
    for (let i = 0; i < 35; i++) {
      const x = .472 + rnd() * .154, y = .27 + rnd() * .10;
      line([x, y], [x + (rnd() - .5) * .014, y + .004 + rnd() * .012], .0018, .41 + rnd() * .15, 1);
    }
    for (const [x, y, size] of [[.28, .19, .026], [.77, .12, .02], [.76, .84, .023], [.32, .81, .02]] as const) {
      line([x, y - size], [x, y + size], .0035, .62, 2, 16);
      line([x - size * .55, y], [x + size * .55, y], .003, .56, 2, 18);
      ellipse(x, y, .005, .009, .80, 6);
    }
    for (let i = 0; i < 60; i++) {
      const x = .22 + rnd() * .64, y = rnd();
      if (Math.hypot((x - .55) * 1.78, y - .49) < .30) continue;
      ellipse(x, y, .0015 + rnd() * .0014, .003, .25 + rnd() * .34, i % 6 === 0 ? 6 : 0);
    }
  } else if (scene === "long-night") {
    rect(0, 0, 1, 1, linear(0, 0, .9, .8, [[0, .47], [.45, .29], [1, .12]]), 7);
    polygon([[0, .65], [.52, .39], [1, .65], [1, 1], [0, 1]], .20, 7);
    polygon([[.015, .105], [.464, -.018], [.466, .394], [.016, .617]], .17, 7);
    polygon([[.044, .132], [.431, .028], [.432, .365], [.044, .547]], linear(.05, .02, .38, .56, [[0, .89], [.55, .75], [1, .58]]), 5);
    line([.039, .555], [.439, .372], .016, .62, 7);
    line([.043, .128], [.437, .023], .011, .59, 7);
    line([.049, .128], [.049, .546], .012, .29, 7, 16);
    line([.249, .077], [.250, .457], .010, .28, 7, 16);
    line([.433, .028], [.435, .375], .012, .28, 7, 16);
    for (let i = 0; i < 8; i++) {
      const y = .15 + i * .041;
      line([.061, y], [.421, y - .097 - i * .009], .004, .46 + i * .022, 7, 18);
    }
    fill("M.011 -.02Q.08 .15 .020 .39L-.03 .63L-.03 -.02Z", linear(0, 0, .10, 0, [[0, .20], [.5, .50], [1, .28]]), 3);
    fill("M.447 -.03Q.413 .13 .468 .34L.523 .37Q.463 .14 .495 -.03Z", .37, 3);
    stroke("M.467 -.01Q.447 .14 .489 .32", .005, .64, 3);
    polygon([[.15, .494], [.205, .467], [.81, .94], [.68, 1]], .42, 5);
    polygon([[.29, .428], [.337, .407], [.99, .83], [.91, 1]], .49, 5);
    polygon([[.405, .371], [.429, .36], [1.05, .68], [1.05, .78]], .45, 5);
    const bed = "M.080 .695Q.274 .533 .479 .456L.883 .347L1.09 .774L.949 1.10L.078 1.10Z";
    fill(bed, .25, 7);
    stroke("M.102 .695L.861 .372L1.04 .74", .023, .16, 7);
    fill("M.088 .720Q.299 .554 .497 .499L.878 .391L1.05 .773L.940 1.03L.066 1.06Z", linear(.30, .50, .69, 1, [[0, .79], [.42, .61], [.70, .38], [1, .58]]), 3);
    fill("M.668 .399Q.737 .288 .864 .326Q.926 .345 .969 .448L.833 .574L.670 .504Q.641 .466 .668 .399Z", .69, 7);
    stroke("M.683 .405Q.748 .323 .854 .347Q.912 .376 .939 .443L.833 .539L.685 .486", .005, .89, 7);
    stroke("M.741 .364L.752 .430L.694 .463M.898 .410L.856 .451L.872 .496", .005, .42, 7);
    fill("M.334 .538Q.366 .452 .483 .418L.618 .426L.676 .524L.588 .609L.386 .627Z", .81, 7);
    stroke("M.355 .545Q.402 .469 .486 .445L.594 .451", .005, .94, 7);
    stroke("M.399 .601Q.448 .545 .504 .544M.363 .554L.413 .563L.391 .589", .005, .53, 7);
    const hair = "M.476 .420Q.461 .354 .488 .302Q.520 .262 .563 .278Q.615 .290 .630 .348Q.650 .396 .623 .450L.588 .493L.520 .478Q.475 .479 .476 .420Z";
    fill(hair, linear(.48, .29, .61, .46, [[0, .85], [.45, .60], [1, .31]]), 2);
    fill("M.496 .365Q.522 .328 .563 .344L.595 .373L.591 .398L.600 .419L.581 .427Q.575 .463 .546 .471L.510 .451L.488 .425L.476 .406L.490 .393Z", .76, 1);
    fill("M.566 .443L.611 .473L.655 .485L.651 .546L.589 .532L.548 .480Z", .67, 1);
    fill("M.596 .461Q.641 .438 .689 .471L.749 .558L.699 .651L.614 .600L.586 .541L.563 .503Z", linear(.60, .46, .74, .64, [[0, .66], [.5, .49], [1, .28]]), 3);
    stroke("M.619 .477L.651 .523L.691 .544M.640 .562L.674 .606M.685 .493L.705 .537", .005, .78, 3);
    fill("M.592 .483Q.574 .484 .565 .512L.543 .553Q.482 .548 .442 .521L.419 .506Q.401 .509 .397 .526L.422 .548Q.468 .598 .550 .601Q.579 .591 .603 .551L.623 .515Z", .71, 1);
    stroke("M.582 .501Q.571 .528 .555 .565Q.491 .571 .449 .541", .005, .90, 1);
    stroke("M.402 .520L.429 .528M.409 .513L.435 .523M.417 .507L.439 .519", .0025, .40, 7);
    stroke("M.497 .399Q.508 .408 .519 .398", .0045, .17, 7);
    stroke("M.487 .414L.499 .417M.513 .438Q.530 .444 .542 .438", .0035, .40, 7);
    for (let i = 0; i < 13; i++) {
      const x = .491 + i * .008;
      stroke(`M${x} ${.315 + Math.sin(i * .6) * .015}Q${x + .012} .347 ${x + .014} ${.376 + Math.sin(i * .7) * .023}`, .0035, i % 3 ? .78 : .42, 2);
    }
    fill("M.692 .567Q.732 .573 .785 .636Q.817 .708 .869 .805L.948 1.04L.593 1.04L.539 .852Q.531 .760 .595 .689Z", linear(.57, .65, .86, 1, [[0, .78], [.25, .62], [.53, .43], [.71, .72], [1, .29]]), 3);
    stroke("M.696 .603Q.644 .675 .641 .751Q.660 .807 .621 .888M.743 .647Q.714 .697 .720 .776L.788 .926M.790 .723Q.764 .790 .821 .854L.858 .984", .007, .30, 3);
    stroke("M.668 .671Q.686 .720 .673 .771M.749 .758Q.743 .811 .786 .852M.588 .829Q.608 .895 .599 .977", .0055, .86, 3);
    for (let i = 0; i < 30; i++) {
      const x = .10 + rnd() * .40, y = .72 + rnd() * .31;
      stroke(`M${x} ${y}Q${x + .026} ${y - .026} ${x + .058} ${y - .020}`, .0028 + rnd() * .002, .32 + rnd() * .36, 3);
    }
    stroke("M.112 .779Q.201 .699 .292 .692L.248 .764L.155 .837M.155 .936L.246 .845L.282 .801M.317 .996Q.302 .913 .354 .873L.406 .824M.488 .710L.452 .788L.506 .854", .006, .38, 3);
    polygon([[.192, .704], [.299, .658], [.371, .715], [.262, .767]], .88, 7);
    line([.262, .756], [.251, .698], .003, .41, 7);
    for (let i = 0; i < 6; i++) {
      const y = .701 + i * .006;
      line([.210, y + .012], [.245, y - .003], .0015, .38, 7);
      line([.268, y + .001], [.319, y - .018], .0015, .38, 7);
    }
    rect(.858, .168, .083, .125, .22, 7);
    rect(.868, .185, .063, .089, .41, 3);
    fill("M.88 .269L.901 .213L.925 .269Z", .58, 7);
  } else if (scene === "torii") {
    rect(0, 0, 1, 1, radial(.57, .41, .83, [[0, .73], [.42, .48], [1, .14]]), 5);
    polygon([[.06, .53], [.17, .35], [.23, .42], [.36, .19], [.44, .31], [.49, .26], [.62, .48], [.77, .32], [.91, .50], [1, .43], [1, .76], [0, .76]], .37, 7);
    polygon([[.25, .51], [.39, .32], [.445, .404], [.50, .355], [.63, .53], [.79, .37], [.89, .51], [1, .50], [1, .76], [0, .76]], .44, 5);
    polygon([[.318, .428], [.39, .32], [.423, .368], [.394, .354], [.373, .379], [.353, .383]], .65, 5);
    const pine = (x: number, bottom: number, h: number, breadth: number, tone: number) => {
      line([x, bottom], [x + h * .022, bottom - h], Math.max(.002, breadth * .075), tone * .70, 7, 16);
      for (let tier = 0; tier < 7; tier++) {
        const t = tier / 7, y = bottom - h + h * t * .83;
        const w = breadth * (.15 + t * .85);
        const points: Point[] = [[x, y - h * .11], [x + w * .52, y + h * .055], [x + w * .33, y + h * .043], [x + w * .91, y + h * .124], [x + w * .48, y + h * .104], [x + w, y + h * .172], [x + w * .12, y + h * .13], [x - w * .92, y + h * .17], [x - w * .46, y + h * .096], [x - w * .78, y + h * .105], [x - w * .35, y + h * .032]];
        polygon(points, tone + t * .025, 3);
        if (h > .3) line([x - w * .65, y + h * .12], [x + w * .77, y + h * .135], .0035, tone + .14, 3);
      }
    };
    for (let i = 0; i < 28; i++) {
      const x = rnd(), h = .07 + rnd() * .20;
      pine(x, .65 + rnd() * .03, h, h * .17, .37 + rnd() * .09);
    }
    fill("M0 .713Q.17 .671 .29 .684Q.425 .702 .502 .687Q.68 .644 .846 .67L1 .72L1 1L0 1Z", linear(0, .68, 0, 1, [[0, .45], [.22, .37], [1, .16]]), 4);
    for (let i = 0; i < 130; i++) {
      const x = rnd(), y = .699 + rnd() * .31;
      const lit = Math.exp(-(((x - .57) / .16) ** 2));
      line([x, y], [x + .008 + rnd() * .043, y], .0015 + (y - .69) * .006, .25 + rnd() * .18 + lit * .23, 4, i % 4 === 0 ? 18 : undefined);
    }
    fill("M0 .55Q.14 .53 .28 .666L.415 .721L.313 .86L.244 1L0 1Z", .23, 7);
    fill("M.797 .704Q.882 .562 1 .544L1 1L.849 1L.724 .788Z", .25, 7);
    pine(.126, .74, .79, .16, .18);
    pine(.24, .69, .53, .086, .24);
    pine(.86, .73, .71, .14, .21);
    pine(.953, .62, .77, .12, .16);
    stroke("M.014 .292Q.168 .234 .314 .326M.887 .209Q.767 .163 .686 .258", .016, .21, 7);
    for (let i = 0; i < 55; i++) {
      const side = i % 2, x = side ? .76 + rnd() * .27 : rnd() * .25;
      const y = .07 + rnd() * .21;
      leaf(x, y, .012 + rnd() * .026, rnd() * Math.PI * 2, .23 + rnd() * .19);
    }
    fill("M.431 .669L.657 .657L.789 1.05L.294 1.05Z", .29, 7);
    for (let i = 0; i < 9; i++) {
      const t = i / 9, y = .675 + t * t * .34;
      const half = .035 + t * .13, h = .008 + t * .023;
      polygon([[.55 - half, y], [.55 + half, y - .005], [.55 + half * 1.10, y + h], [.55 - half * 1.14, y + h + .006]], .46 + rnd() * .16, 7);
      line([.55 - half * .8, y + h * .35], [.55 + half * .75, y + h * .25], .0025, .70, 7);
    }
    const leftPost = "M.414 .277L.444 .281L.426 .766L.389 .773Z";
    const rightPost = "M.698 .280L.728 .277L.755 .770L.717 .766Z";
    stroke(leftPost, .009, .16, 7); stroke(rightPost, .009, .16, 7);
    fill(leftPost, linear(.389, 0, .444, 0, [[0, .38], [.48, .78], [1, .47]]), 2, 16);
    fill(rightPost, linear(.698, 0, .755, 0, [[0, .41], [.5, .74], [1, .34]]), 2, 16);
    fill("M.347 .343L.787 .343L.784 .376L.350 .376Z", .57, 2, 18);
    line([.352, .344], [.781, .344], .0045, .86, 2, 18);
    fill("M.552 .270L.582 .270L.582 .349L.552 .349Z", .49, 2, 16);
    const beam = "M.305 .213Q.430 .251 .565 .244Q.714 .252 .831 .210L.816 .259Q.698 .288 .566 .280Q.423 .288 .320 .259Z";
    stroke(beam, .010, .15, 7);
    fill(beam, linear(0, .21, 0, .29, [[0, .85], [.46, .64], [1, .38]]), 2, 18);
    stroke("M.312 .214Q.547 .280 .823 .212", .007, .87, 2, 18);
    stroke("M.327 .270Q.566 .304 .808 .270", .007, .20, 7, 18);
    polygon([[.545, .294], [.588, .294], [.589, .333], [.545, .333]], .19, 7);
    line([.567, .301], [.567, .325], .004, .77, 2, 16);
    line([.555, .309], [.579, .309], .003, .76, 2, 18);
    rect(.386, .742, .047, .035, .20, 7);
    rect(.711, .742, .049, .035, .20, 7);
    const lantern = (x: number, y: number, size: number) => {
      ellipse(x, y, size * 2.3, size * 3.4, radial(x, y, size * 3.5, [[0, .69], [.35, .39], [1, .22]]), 5);
      rect(x - size * .55, y - size, size * 1.1, size * 2, .91, 6);
      line([x - size * .69, y - size * 1.1], [x + size * .69, y - size * 1.1], .006, .16, 7, 18);
      polygon([[x - size, y - size * 1.22], [x, y - size * 1.9], [x + size, y - size * 1.22]], .28, 7);
      line([x - size * .61, y - size], [x - size * .61, y + size], .004, .25, 7, 16);
      line([x + size * .61, y - size], [x + size * .61, y + size], .004, .25, 7, 16);
      line([x - size * .68, y + size], [x + size * .68, y + size], .006, .23, 7, 18);
      line([x, y + size], [x, y + size * 2.2], .008, .32, 7, 16);
    };
    lantern(.352, .769, .018); lantern(.791, .813, .024);
    for (let i = 0; i < 80; i++) {
      const side = i % 2, x = side ? .84 + rnd() * .16 : rnd() * .26, y = .79 + rnd() * .23;
      leaf(x, y, .008 + rnd() * .014, -Math.PI * rnd(), .28 + rnd() * .23);
    }
    stroke("M.465 .634Q.554 .611 .664 .628M.478 .645Q.570 .624 .638 .642", .006, .63, 5);
  } else {
    rect(0, 0, 1, 1, radial(.57, .46, .76, [[0, .27], [.45, .15], [1, .07]]));
    fill("M.263 .820Q.193 .679 .295 .551Q.235 .414 .364 .355Q.342 .228 .456 .226Q.418 .124 .515 .093Q.573 .043 .615 .136Q.689 .098 .713 .206Q.825 .230 .754 .366Q.850 .430 .779 .560Q.886 .715 .754 .859Z", linear(.35, .1, .72, .9, [[0, .47], [.30, .80], [.59, .66], [1, .33]]), 5);
    stroke("M.339 .746Q.252 .650 .361 .526Q.271 .412 .415 .358Q.389 .242 .477 .262M.662 .216Q.745 .254 .670 .367Q.793 .396 .698 .533Q.800 .599 .735 .701", .019, .84, 5);
    stroke("M.395 .638Q.335 .567 .419 .476M.473 .211Q.448 .145 .500 .137M.695 .690Q.746 .740 .702 .798", .012, .48, 4);
    for (let i = 0; i < 75; i++) {
      const a = rnd() * Math.PI * 2, r = .14 + rnd() * .15;
      const x = .55 + Math.cos(a) * r, y = .48 + Math.sin(a) * r * 1.7;
      if (x > .47 && x < .66 && y > .14 && y < .85) continue;
      leaf(x, y, .005 + rnd() * .011, a + 1, .36 + rnd() * .30, i % 4 ? 4 : 6);
    }
    fill("M.517 .779L.551 .772L.546 .932L.509 .947L.486 .938L.499 .914Z", .22, 7);
    fill("M.582 .767L.614 .784L.624 .918L.654 .941L.650 .953L.603 .947L.590 .920Z", .26, 7);
    stroke("M.509 .933L.539 .932M.606 .935L.645 .944", .005, .54, 7, 18);
    const coat = "M.514 .327Q.547 .299 .585 .323L.625 .363L.643 .467L.613 .556Q.622 .644 .652 .745L.700 .833Q.660 .872 .608 .836L.570 .799L.536 .854Q.471 .846 .420 .905L.385 .886Q.463 .760 .465 .660L.466 .533L.469 .416Z";
    stroke(coat, .012, .12, 7);
    fill(coat, linear(.46, .36, .64, .75, [[0, .45], [.22, .26], [.49, .37], [.73, .19], [1, .44]]), 3);
    fill("M.510 .382Q.500 .471 .508 .554L.488 .709L.422 .852L.484 .809L.540 .688L.556 .539Z", .34, 3);
    fill("M.574 .362L.599 .417L.587 .525L.609 .697L.661 .813L.616 .796L.567 .681L.551 .535Z", .21, 7);
    stroke("M.514 .346Q.494 .421 .487 .506M.497 .575Q.505 .694 .454 .814M.549 .652L.530 .784M.590 .622L.625 .771M.615 .715L.654 .805", .006, .66, 3);
    stroke("M.476 .704Q.477 .770 .425 .855M.551 .586L.542 .684M.572 .699L.595 .789", .004, .14, 7);
    fill("M.545 .273L.580 .269L.586 .328L.564 .351L.536 .324Z", .61, 1);
    fill("M.546 .193Q.579 .178 .602 .206L.608 .234L.624 .251L.609 .262L.606 .284Q.589 .302 .565 .281L.550 .262L.530 .248Z", .69, 1);
    fill("M.536 .203Q.516 .198 .513 .224L.527 .244L.544 .232L.546 .272L.559 .258L.570 .213Q.593 .222 .607 .218L.601 .183Q.574 .151 .545 .173L.523 .184Z", .18, 7);
    fill("M.532 .184Q.501 .175 .499 .143Q.515 .151 .520 .134Q.529 .151 .542 .152L.561 .174Z", .27, 3);
    stroke("M.521 .198L.546 .179L.577 .177M.535 .220L.551 .201", .004, .56, 3);
    line([.592, .239], [.604, .242], .0038, .19, 7);
    line([.598, .271], [.607, .270], .0025, .35, 7);
    polygon([[.539, .310], [.564, .342], [.585, .309], [.597, .326], [.568, .383], [.521, .335]], .53, 3);
    line([.539, .322], [.565, .363], .006, .80, 1);
    line([.582, .324], [.568, .357], .004, .73, 1);
    fill("M.598 .350Q.634 .359 .644 .407L.660 .494L.638 .534L.602 .510L.594 .458L.568 .408Z", .38, 3);
    stroke("M.618 .377L.627 .439L.646 .487M.611 .468L.625 .509", .006, .65, 3);
    fill("M.628 .514L.652 .525L.647 .576Q.636 .593 .624 .580L.612 .550Z", .65, 1);
    stroke("M.627 .548L.636 .558L.635 .579M.640 .541L.645 .562", .0025, .25, 7);
    fill("M.477 .527L.619 .527L.621 .561L.477 .572Z", .16, 7);
    line([.483, .536], [.613, .537], .005, .53, 3, 18);
    polygon([[.547, .538], [.568, .537], [.570, .559], [.550, .562]], .60, 2);
    stroke("M.359 .678Q.526 .606 .790 .521", .019, .12, 7);
    stroke("M.362 .676Q.557 .603 .787 .520", .011, .47, 7);
    stroke("M.367 .670Q.557 .595 .787 .515", .0045, .92, 1, 14);
    line([.640, .548], [.712, .521], .014, .24, 7);
    for (let i = 0; i < 7; i++) {
      const x = .651 + i * .009, y = .544 - i * .0035;
      line([x - .002, y - .007], [x + .003, y + .006], .0025, .65, 3);
    }
    line([.632, .536], [.644, .564], .006, .76, 2);
    stroke("M.478 .363Q.446 .408 .444 .479L.474 .525L.503 .492L.484 .453L.515 .402", .021, .24, 3);
    stroke("M.484 .375Q.464 .421 .462 .461L.483 .491", .005, .59, 3);
    fill("M0 .679Q.060 .681 .133 .753Q.181 .799 .211 .737Q.247 .629 .288 .654Q.312 .689 .275 .742Q.243 .810 .325 .873Q.409 .915 .484 1.06L0 1.06Z", .29, 4);
    fill("M1 .539Q.939 .597 .914 .737Q.880 .836 .816 .785Q.753 .730 .758 .674Q.766 .620 .804 .631Q.845 .659 .804 .692Q.792 .735 .862 .741Q.921 .740 .914 .650Q.908 .570 .974 .540Z", .40, 4);
    fill("M.481 1.03Q.631 .879 .754 .883Q.871 .899 1 .806L1 1.04Z", .32, 4);
    stroke("M-.03 .655Q.088 .665 .152 .754Q.203 .830 .242 .738Q.264 .679 .284 .681Q.296 .702 .269 .740Q.217 .832 .325 .891", .013, .84, 4);
    stroke("M1.03 .535Q.940 .582 .932 .681Q.927 .793 .848 .773Q.764 .746 .776 .680Q.783 .649 .803 .654Q.815 .668 .798 .682", .014, .92, 4);
    stroke("M-.01 .820Q.124 .807 .225 .907Q.312 .974 .422 1.019M.595 1.034Q.708 .911 .821 .942Q.915 .953 1.03 .867", .010, .72, 4);
    stroke("M.065 .733Q.121 .761 .157 .825M.098 .868Q.156 .872 .195 .912M.842 .807Q.900 .850 .940 .775M.687 .974Q.748 .933 .801 .968", .005, .54, 4);
    for (let i = 0; i < 100; i++) {
      const side = i % 2;
      const x = side ? .79 + rnd() * .23 : rnd() * .29;
      const y = .69 + rnd() * .32;
      const size = .0018 + rnd() * .0035;
      ellipse(x, y, size, size * 1.4, .44 + rnd() * .43, i % 7 === 0 ? 6 : 4);
    }
    for (let i = 0; i < 30; i++) {
      const x = .20 + rnd() * .68, y = .51 + rnd() * .46;
      if (x > .44 && x < .68 && y < .88) continue;
      line([x, y], [x - .006, y - .018], .0025, .70, 4, 14);
    }
  }
  return { canvas, mask };
}
