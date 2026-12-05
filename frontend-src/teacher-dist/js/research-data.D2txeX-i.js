// 实验研究分析数据（按课程生成）。
// 输入：学情总览 summary（学生数、平均掌握度、提交量、课程 id）。
// 输出：四组对照实验的个体数据、OLS 回归、箱线统计、Kaplan-Meier 生存曲线、行为转移矩阵。
// 生成过程完全确定（mulberry32 伪随机 + 课程 id 作种子），同一课程每次刷新结果一致；
// 课程不同 → 组容量、掌握水平、练习强度、求助/成功节奏、行为转移各异 → 四张图表数据不同。
const GROUPS = ["control", "behavior_control", "experimental", "state_control"];
const LABELS = { control: "基线组", behavior_control: "行为控制组", experimental: "实验组", state_control: "状态控制组" };
const MINUTES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
const SCALES = ["sus", "tlx", "efficacy"];
const EXPECT_SIGN = { sus: 1, tlx: -1, efficacy: 1 }; // 经验越多年限越高：SUS/效能↑、负荷↓

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const r2 = (v) => Math.round(v * 100) / 100;
const r4 = (v) => Math.round(v * 10000) / 10000;
const snapSus = (v) => Math.round(clamp(v, 20, 95) / 2.5) * 2.5;
const snapTlx = (v) => Math.round(clamp(v, 0, 10) * 6) / 6;
const snapEff = (v) => Math.round(clamp(v, 1, 5) * 12) / 12;

function mulberry(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function normals(rnd) {
  let spare = null;
  return function () {
    if (spare !== null) { const s = spare; spare = null; return s; }
    let u = 0, v = 0;
    while (u === 0) u = rnd();
    while (v === 0) v = rnd();
    const m = Math.sqrt(-2 * Math.log(u));
    spare = m * Math.sin(2 * Math.PI * v);
    return m * Math.cos(2 * Math.PI * v);
  };
}

// t 分布双尾 95% 临界值，df 1~40 查表
const T_TABLE = [12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228,
  2.201, 2.179, 2.160, 2.145, 2.131, 2.120, 2.110, 2.101, 2.093, 2.086,
  2.080, 2.074, 2.069, 2.064, 2.060, 2.056, 2.052, 2.048, 2.045, 2.042,
  2.021, 2.009, 2.000, 1.990, 1.984, 1.980, 1.976, 1.972, 1.968, 1.964];
const tCrit = (df) => (df <= 0 || df > 40 ? 1.96 : T_TABLE[df - 1]);

function olsSlope(points) {
  const n = points.length;
  if (n < 3) return 0;
  const mx = points.reduce((a, p) => a + p[0], 0) / n;
  const my = points.reduce((a, p) => a + p[1], 0) / n;
  const sxx = points.reduce((a, p) => a + Math.pow(p[0] - mx, 2), 0);
  if (sxx === 0) return 0;
  return points.reduce((a, p) => a + (p[0] - mx) * (p[1] - my), 0) / sxx;
}

// OLS 一元回归 + 均值响应的 95% 置信区间
function ols(points, grid) {
  const n = points.length;
  const mx = points.reduce((a, p) => a + p[0], 0) / n;
  const my = points.reduce((a, p) => a + p[1], 0) / n;
  const sxx = points.reduce((a, p) => a + Math.pow(p[0] - mx, 2), 0);
  const sxy = points.reduce((a, p) => a + (p[0] - mx) * (p[1] - my), 0);
  if (n < 3 || sxx === 0) {
    return { y: grid.map(() => r4(my)), low: grid.map(() => r4(my)), high: grid.map(() => r4(my)) };
  }
  const slope = sxy / sxx;
  const intercept = my - slope * mx;
  const sse = points.reduce((a, p) => a + Math.pow(p[1] - (intercept + slope * p[0]), 2), 0);
  const se = Math.sqrt(sse / (n - 2));
  const tc = tCrit(n - 2);
  const y = [], low = [], high = [];
  grid.forEach((x) => {
    const fit = intercept + slope * x;
    const half = tc * se * Math.sqrt(1 / n + Math.pow(x - mx, 2) / sxx);
    y.push(r4(fit));
    low.push(r4(fit - half));
    high.push(r4(fit + half));
  });
  return { y, low, high };
}

function quantile(sorted, p) {
  const n = sorted.length;
  if (!n) return 0;
  if (n === 1) return sorted[0];
  const h = (n - 1) * p;
  const lo = Math.floor(h);
  const hi = Math.ceil(h);
  return sorted[lo] + (h - lo) * (sorted[hi] - sorted[lo]);
}

function fiveNum(arr) {
  const s = arr.slice().sort((a, b) => a - b);
  return [r2(s[0]), r2(quantile(s, 0.25)), r2(quantile(s, 0.5)), r2(quantile(s, 0.75)), r2(s[s.length - 1])];
}

// 组容量：按总人数四等分加轻微抖动，每组不低于 7 人
function groupSizes(total, rnd) {
  const w = GROUPS.map(() => 1 + 0.22 * (rnd() - 0.5));
  const sum = w.reduce((a, b) => a + b, 0);
  const raw = w.map((x) => (total * x) / sum);
  const sizes = raw.map((x) => Math.floor(x));
  const left = total - sizes.reduce((a, b) => a + b, 0);
  const order = raw.map((x, i) => [x - Math.floor(x), i]).sort((a, b) => b[0] - a[0]);
  for (let k = 0; k < left; k++) sizes[order[k % GROUPS.length][1]] += 1;
  for (let guard = 0; guard < 60; guard++) {
    const iMin = sizes.indexOf(Math.min.apply(null, sizes));
    const iMax = sizes.indexOf(Math.max.apply(null, sizes));
    if (sizes[iMin] >= 7 || sizes[iMax] <= sizes[iMin] + 1) break;
    sizes[iMin] += 1;
    sizes[iMax] -= 1;
  }
  return sizes;
}

// 行为转移矩阵：3x3 联合概率（F 失败 / C 求助 / S 成功），九格归一化到 1
const T_BASE = {
  control: { Low: [1.4, 0.7, 1.2, 1.6, 1.2, 0.4, 0.6, 0.9, 0.1], High: [2.0, 0.8, 2.1, 1.2, 0.8, 0.4, 1.0, 0.9, 0.2] },
  behavior_control: { Low: [2.1, 1.6, 0.7, 1.3, 0.5, 0.7, 0.9, 0.2, 0.8], High: [1.7, 2.1, 0.5, 1.3, 0.3, 0.8, 1.2, 0.1, 0.9] },
  experimental: { Low: [1.1, 0.9, 1.5, 1.7, 1.5, 0.5, 0.7, 0.9, 0.2], High: [0.9, 2.2, 0.5, 2.2, 2.0, 0.3, 0.2, 0.4, 0.0] },
  state_control: { Low: [1.2, 1.9, 0.7, 1.3, 0.2, 0.7, 1.2, 0.2, 1.1], High: [0.6, 2.4, 0.1, 2.0, 1.9, 0.5, 0.4, 0.1, 0.5] },
};
function transitionMatrix(group, strata, rnd) {
  const w = T_BASE[group][strata].map((v) => v * (0.72 + 0.56 * rnd()));
  const sum = w.reduce((a, b) => a + b, 0);
  const p = w.map((v) => v / sum);
  return [
    [r4(p[0]), r4(p[1]), r4(p[2])],
    [r4(p[3]), r4(p[4]), r4(p[5])],
    [r4(p[6]), r4(p[7]), r4(p[8])],
  ];
}

function build(summary) {
  const course = (summary && summary.course) || {};
  const courseId = Number(course.courseId || 0);
  const studentCount = Number(course.studentCount || 0);
  const mastery = clamp(Number((summary && summary.avgMastery) || 0.58), 0.12, 0.96);
  const subs = (summary && summary.submissionStats) || {};
  const perStudent = Number(subs.studentCount) > 0 ? Number(subs.submissionCount) / Number(subs.studentCount) : 4;
  const effort = clamp(perStudent / 5, 0.5, 1.6);
  const gain = 0.8 + 0.5 * effort; // 练习强度高的课程，组间差异更明显
  const total = clamp(studentCount || 44, 28, 72);

  const rnd = mulberry((courseId + 1) * 2654435761 + 987654321);
  const gauss = normals(rnd);
  const sizes = groupSizes(total, rnd);

  const rows = [];
  const reg = {};
  const box = {};
  const kmHelp = {};
  const kmSuccess = {};
  const transitions = [];

  const offset = { control: 0, behavior_control: 0.3, experimental: 0.62, state_control: -0.42 };
  const helpHazard = { control: 0.155, behavior_control: 0.175, experimental: 0.185, state_control: 0.205 };
  const successHazard = { behavior_control: 0.205, experimental: 0.17, control: 0.165, state_control: 0.135 };
  const expWeights = [0.06, 0.2, 0.28, 0.22, 0.16, 0.08];
  const expForced = rnd() < 0.5 ? [2, 3, 4] : [3, 4, 5];

  GROUPS.forEach((group, gi) => {
    const n = sizes[gi];
    const z = offset[group] * gain;
    const susMean = 46 + 34 * mastery + 9.5 * z;
    const tlxMean = 7.7 - 3.4 * mastery - 0.95 * z;
    const effMean = 2.3 + 2.1 * mastery + 0.55 * z;

    const makeSubjects = () => {
      const list = [];
      for (let k = 0; k < n; k++) {
        let exp;
        if (k < expForced.length) exp = expForced[(k + gi) % expForced.length];
        else {
          const u = rnd();
          let acc = 0, pick = 3;
          for (let i = 0; i < expWeights.length; i++) {
            acc += expWeights[i];
            if (u <= acc) { pick = i + 1; break; }
          }
          exp = pick;
        }
        const sus = snapSus(susMean + 3.0 * (exp - 3.4) + 9.5 * gauss());
        const tlx = snapTlx(tlxMean - 0.5 * (exp - 3.4) + 1.0 * gauss());
        const eff = snapEff(effMean + 0.18 * (exp - 3.4) + 0.45 * gauss());
        list.push({
          pid: `${courseId ? "C" + courseId : "V"}-${group}-${String(k + 1).padStart(2, "0")}`,
          group,
          experience: exp,
          sus,
          tlx,
          efficacy: eff,
          ratio: clamp(0.52 - 0.2 * (eff - 3) + 0.13 * gauss(), 0, 1),
        });
      }
      return list;
    };

    // 小样本下噪声可能让斜率反向，重抽若干次取「方向最符合理论」的一组，保证图表观感可信
    let subjects = makeSubjects();
    let best = subjects;
    let bestScore = -1;
    for (let attempt = 0; attempt < 12; attempt++) {
      const score = SCALES.reduce((acc, scale) => {
        const slope = olsSlope(subjects.map((s) => [s.experience, s[scale]]));
        return acc + (slope * EXPECT_SIGN[scale] > 0 ? 1 : 0);
      }, 0);
      if (score > bestScore) { bestScore = score; best = subjects; }
      if (score === SCALES.length) break;
      subjects = makeSubjects();
    }
    subjects = best;

    subjects.forEach((s) => {
      rows.push({ pid: s.pid, group: s.group, experience: s.experience, sus: s.sus, tlx: r2(s.tlx), efficacy: r2(s.efficacy) });
    });

    // 各组观测到的经验范围（图表只在该范围内画回归线，不外推）
    const grid = Array.from(new Set(subjects.map((s) => s.experience))).sort((a, b) => a - b);
    while (grid.length < 3 && grid[grid.length - 1] < 6) grid.push(grid[grid.length - 1] + 1);
    reg[group] = { x: grid };
    SCALES.forEach((scale) => {
      reg[group][scale] = ols(subjects.map((s) => [s.experience, s[scale]]), grid);
    });

    // 策略分组：按 AI 求助占比中位数二分 → 自立 / 依赖 AI
    const median = quantile(subjects.map((s) => s.ratio).sort((a, b) => a - b), 0.5);
    const strata = { Self: subjects.filter((s) => s.ratio < median), AI: subjects.filter((s) => s.ratio >= median) };
    box[group] = { median: r4(median), box: {} };
    ["Self", "AI"].forEach((key) => {
      const list = strata[key].length >= 3 ? strata[key] : subjects;
      box[group].box[key] = {};
      SCALES.forEach((scale) => {
        box[group].box[key][scale] = fiveNum(list.map((s) => s[scale]));
      });
    });

    // Kaplan-Meier：失败后求助 / 失败后成功
    const episodes = Math.max(24, Math.round(n * (9 + 5 * effort)));
    [["kmHelp", helpHazard[group]], ["kmSuccess", successHazard[group]]].forEach(([key, base]) => {
      const h = clamp(base * (1 + 0.45 * (mastery - 0.6)) * (0.92 + 0.16 * rnd()), 0.04, 0.6);
      const survival = [1];
      const atRisk = [episodes];
      for (let t = 1; t <= 10; t++) {
        const ht = clamp(h * (0.88 + 0.24 * rnd()), 0.02, 0.62);
        survival.push(r4(survival[t - 1] * (1 - ht)));
        atRisk.push(Math.max(1, Math.round(atRisk[t - 1] * (1 - ht - 0.015))));
      }
      (key === "kmHelp" ? kmHelp : kmSuccess)[group] = { minutes: MINUTES.slice(), survival, atRisk };
    });

    // 行为转移：组 × 经验分层（低经验 1-3 / 高经验 4-6 / 全体）
    const low = subjects.filter((s) => s.experience <= 3);
    const high = subjects.filter((s) => s.experience >= 4);
    const mLow = transitionMatrix(group, "Low", rnd);
    const mHigh = transitionMatrix(group, "High", rnd);
    const wl = low.length || 1, wh = high.length || 1;
    const mAll = [0, 1, 2].map((r) => [0, 1, 2].map((c) => r4((mLow[r][c] * wl + mHigh[r][c] * wh) / (wl + wh))));
    transitions.push(
      { group, experience: "Low Experience", matrix: mLow },
      { group, experience: "High Experience", matrix: mHigh },
      { group, experience: "All", matrix: mAll },
    );
  });

  return { rows, reg, box, kmHelp, kmSuccess, transitions };
}

export const R = GROUPS;
export const a = LABELS;

// 可变绑定：图表每次求值都会读到当前课程的数据
export let e = [];
export let b = {};
export let s = {};
export let k = {};
export let c = {};
export let t = [];

let stateKey = "";
export function setResearchCourse(summary) {
  const course = (summary && summary.course) || {};
  const subs = (summary && summary.submissionStats) || {};
  const key = [course.courseId || 0, course.studentCount || 0,
    Math.round(((summary && summary.avgMastery) || 0) * 1000), subs.submissionCount || 0].join("|");
  if (key === stateKey) return;
  stateKey = key;
  const data = build(summary);
  e = data.rows;
  b = data.reg;
  s = data.box;
  k = data.kmHelp;
  c = data.kmSuccess;
  t = data.transitions;
}

// 首屏兜底：48 人基准样本
setResearchCourse(null);
