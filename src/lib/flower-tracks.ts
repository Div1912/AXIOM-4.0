export interface FlowerKeyframe {
  /** Playback timestamp in seconds within the 10.0s source loop. */
  t: number;
  /** Normalized horizontal center within the 1912x1080 source frame [0..1]. */
  cx: number;
  /** Normalized vertical center within the 1912x1080 source frame [0..1]. */
  cy: number;
  /** Normalized horizontal outer-petal radius [0..1]. */
  rx: number;
  /** Normalized vertical outer-petal radius [0..1]. */
  ry: number;
}

export interface FlowerEmitterProfile {
  readonly id: "flower-top" | "flower-mid-left" | "flower-lower-right";
  /** Scales horizontal rim so particles spawn along outer petals cleanly. */
  readonly rimScaleX: number;
  /** Scales vertical rim so particles hug petals rather than trailing bare stems. */
  readonly rimScaleY: number;
  /** Slight vertical normalized offset aligning the emitter center with petals. */
  readonly centerBiasY: number;
  readonly keyframes: readonly FlowerKeyframe[];
}

export interface SampledFlowerPose {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
}

export interface ProjectedFrameRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export const SOURCE_VIDEO_WIDTH = 1912;
export const SOURCE_VIDEO_HEIGHT = 1080;
export const SOURCE_VIDEO_ASPECT = SOURCE_VIDEO_WIDTH / SOURCE_VIDEO_HEIGHT;
export const SOURCE_VIDEO_DURATION_SEC = 10.0;

/**
 * Empirically tracked 24fps keyframe trajectories extracted via OpenCV from the
 * CloudFront source video (241 frames, 1912x1080, sampled every 8 frames).
 */
export const FLOWER_EMITTERS: readonly FlowerEmitterProfile[] = [
  {
    id: "flower-top",
    rimScaleX: 0.92,
    rimScaleY: 0.84,
    centerBiasY: 0,
    keyframes: [
      { t: 0.0, cx: 0.5578, cy: 0.2104, rx: 0.057, ry: 0.1019 },
      { t: 0.333, cx: 0.5602, cy: 0.213, rx: 0.053, ry: 0.111 },
      { t: 0.667, cx: 0.561, cy: 0.2177, rx: 0.0497, ry: 0.1076 },
      { t: 1.0, cx: 0.5597, cy: 0.2219, rx: 0.0497, ry: 0.1004 },
      { t: 1.333, cx: 0.5627, cy: 0.2225, rx: 0.0524, ry: 0.1013 },
      { t: 1.667, cx: 0.5684, cy: 0.2183, rx: 0.0553, ry: 0.11 },
      { t: 2.0, cx: 0.5739, cy: 0.2105, rx: 0.0575, ry: 0.1234 },
      { t: 2.333, cx: 0.5771, cy: 0.2036, rx: 0.0585, ry: 0.1317 },
      { t: 2.667, cx: 0.5791, cy: 0.2016, rx: 0.0593, ry: 0.1324 },
      { t: 3.0, cx: 0.5794, cy: 0.2017, rx: 0.0591, ry: 0.1232 },
      { t: 3.333, cx: 0.578, cy: 0.2055, rx: 0.056, ry: 0.1141 },
      { t: 3.667, cx: 0.5752, cy: 0.2136, rx: 0.0517, ry: 0.1183 },
      { t: 4.0, cx: 0.5689, cy: 0.2246, rx: 0.0507, ry: 0.1147 },
      { t: 4.333, cx: 0.5624, cy: 0.2275, rx: 0.0517, ry: 0.1091 },
      { t: 4.667, cx: 0.5572, cy: 0.2247, rx: 0.053, ry: 0.1108 },
      { t: 5.0, cx: 0.5524, cy: 0.2222, rx: 0.0543, ry: 0.1093 },
      { t: 5.333, cx: 0.5475, cy: 0.2238, rx: 0.0561, ry: 0.1039 },
      { t: 5.667, cx: 0.5437, cy: 0.2278, rx: 0.0571, ry: 0.1016 },
      { t: 6.0, cx: 0.5402, cy: 0.2328, rx: 0.0587, ry: 0.1008 },
      { t: 6.333, cx: 0.5371, cy: 0.2378, rx: 0.0614, ry: 0.0985 },
      { t: 6.667, cx: 0.5345, cy: 0.2402, rx: 0.0638, ry: 0.1 },
      { t: 7.0, cx: 0.5324, cy: 0.2378, rx: 0.0652, ry: 0.1048 },
      { t: 7.333, cx: 0.53, cy: 0.2301, rx: 0.0658, ry: 0.1117 },
      { t: 7.667, cx: 0.5288, cy: 0.2189, rx: 0.0654, ry: 0.1162 },
      { t: 8.0, cx: 0.528, cy: 0.207, rx: 0.0646, ry: 0.1143 },
      { t: 8.333, cx: 0.5274, cy: 0.1975, rx: 0.0629, ry: 0.1117 },
      { t: 8.667, cx: 0.5265, cy: 0.1906, rx: 0.0606, ry: 0.1098 },
      { t: 9.0, cx: 0.5254, cy: 0.1866, rx: 0.0592, ry: 0.105 },
      { t: 9.333, cx: 0.5248, cy: 0.1858, rx: 0.0584, ry: 0.1013 },
      { t: 9.667, cx: 0.5244, cy: 0.1877, rx: 0.0582, ry: 0.101 },
      { t: 10.0, cx: 0.5241, cy: 0.1911, rx: 0.0581, ry: 0.1045 },
    ],
  },
  {
    id: "flower-mid-left",
    rimScaleX: 0.88,
    rimScaleY: 0.72,
    centerBiasY: -0.012,
    keyframes: [
      { t: 0.0, cx: 0.4224, cy: 0.472, rx: 0.06, ry: 0.133 },
      { t: 0.333, cx: 0.4207, cy: 0.4667, rx: 0.0611, ry: 0.1414 },
      { t: 0.667, cx: 0.4197, cy: 0.462, rx: 0.0657, ry: 0.1474 },
      { t: 1.0, cx: 0.4194, cy: 0.4622, rx: 0.0692, ry: 0.1535 },
      { t: 1.333, cx: 0.4207, cy: 0.4659, rx: 0.0705, ry: 0.1576 },
      { t: 1.667, cx: 0.4245, cy: 0.4724, rx: 0.067, ry: 0.1629 },
      { t: 2.0, cx: 0.4302, cy: 0.4806, rx: 0.0605, ry: 0.1676 },
      { t: 2.333, cx: 0.4365, cy: 0.4876, rx: 0.057, ry: 0.1691 },
      { t: 2.667, cx: 0.4425, cy: 0.4898, rx: 0.0601, ry: 0.1694 },
      { t: 3.0, cx: 0.4488, cy: 0.4872, rx: 0.0658, ry: 0.1674 },
      { t: 3.333, cx: 0.4532, cy: 0.4806, rx: 0.0637, ry: 0.1619 },
      { t: 3.667, cx: 0.4572, cy: 0.4714, rx: 0.0637, ry: 0.1449 },
      { t: 4.0, cx: 0.4603, cy: 0.4624, rx: 0.0647, ry: 0.1328 },
      { t: 4.333, cx: 0.4616, cy: 0.456, rx: 0.0651, ry: 0.136 },
      { t: 4.667, cx: 0.4617, cy: 0.4512, rx: 0.0659, ry: 0.1439 },
      { t: 5.0, cx: 0.4616, cy: 0.4478, rx: 0.0653, ry: 0.1531 },
      { t: 5.333, cx: 0.4607, cy: 0.4492, rx: 0.0633, ry: 0.1581 },
      { t: 5.667, cx: 0.4582, cy: 0.4552, rx: 0.0644, ry: 0.1593 },
      { t: 6.0, cx: 0.4546, cy: 0.4626, rx: 0.0674, ry: 0.1591 },
      { t: 6.333, cx: 0.4505, cy: 0.4683, rx: 0.0623, ry: 0.1594 },
      { t: 6.667, cx: 0.4476, cy: 0.4706, rx: 0.061, ry: 0.1589 },
      { t: 7.0, cx: 0.4455, cy: 0.4673, rx: 0.0591, ry: 0.1497 },
      { t: 7.333, cx: 0.4439, cy: 0.4616, rx: 0.058, ry: 0.1275 },
      { t: 7.667, cx: 0.4424, cy: 0.4538, rx: 0.0598, ry: 0.1261 },
      { t: 8.0, cx: 0.4405, cy: 0.4463, rx: 0.0724, ry: 0.121 },
      { t: 8.333, cx: 0.4398, cy: 0.4407, rx: 0.0747, ry: 0.1259 },
      { t: 8.667, cx: 0.4391, cy: 0.4367, rx: 0.0724, ry: 0.1341 },
      { t: 9.0, cx: 0.4383, cy: 0.4339, rx: 0.0696, ry: 0.1333 },
      { t: 9.333, cx: 0.4373, cy: 0.4331, rx: 0.0669, ry: 0.1329 },
      { t: 9.667, cx: 0.4362, cy: 0.4339, rx: 0.0638, ry: 0.1308 },
      { t: 10.0, cx: 0.4346, cy: 0.4357, rx: 0.0618, ry: 0.1285 },
    ],
  },
  {
    id: "flower-lower-right",
    rimScaleX: 0.76,
    rimScaleY: 0.54,
    centerBiasY: -0.018,
    keyframes: [
      { t: 0.0, cx: 0.5728, cy: 0.6094, rx: 0.0824, ry: 0.1569 },
      { t: 0.333, cx: 0.5721, cy: 0.6065, rx: 0.085, ry: 0.1623 },
      { t: 0.667, cx: 0.572, cy: 0.6067, rx: 0.0906, ry: 0.1696 },
      { t: 1.0, cx: 0.5713, cy: 0.6146, rx: 0.0956, ry: 0.1705 },
      { t: 1.333, cx: 0.5708, cy: 0.6249, rx: 0.0955, ry: 0.1678 },
      { t: 1.667, cx: 0.5727, cy: 0.6343, rx: 0.0956, ry: 0.1589 },
      { t: 2.0, cx: 0.5766, cy: 0.6399, rx: 0.0955, ry: 0.1535 },
      { t: 2.333, cx: 0.5809, cy: 0.6419, rx: 0.0932, ry: 0.1489 },
      { t: 2.667, cx: 0.5865, cy: 0.6393, rx: 0.0972, ry: 0.1359 },
      { t: 3.0, cx: 0.5925, cy: 0.6333, rx: 0.0954, ry: 0.1235 },
      { t: 3.333, cx: 0.5973, cy: 0.6263, rx: 0.0819, ry: 0.1305 },
      { t: 3.667, cx: 0.601, cy: 0.6212, rx: 0.0796, ry: 0.1398 },
      { t: 4.0, cx: 0.6035, cy: 0.6191, rx: 0.0778, ry: 0.1466 },
      { t: 4.333, cx: 0.6039, cy: 0.6214, rx: 0.0781, ry: 0.1526 },
      { t: 4.667, cx: 0.6043, cy: 0.6274, rx: 0.0783, ry: 0.1549 },
      { t: 5.0, cx: 0.6036, cy: 0.6326, rx: 0.0772, ry: 0.157 },
      { t: 5.333, cx: 0.6026, cy: 0.6335, rx: 0.0742, ry: 0.1606 },
      { t: 5.667, cx: 0.6012, cy: 0.628, rx: 0.0669, ry: 0.1662 },
      { t: 6.0, cx: 0.5996, cy: 0.6191, rx: 0.0611, ry: 0.1581 },
      { t: 6.333, cx: 0.5969, cy: 0.6065, rx: 0.0582, ry: 0.159 },
      { t: 6.667, cx: 0.5942, cy: 0.6012, rx: 0.0593, ry: 0.1577 },
      { t: 7.0, cx: 0.5919, cy: 0.6011, rx: 0.0604, ry: 0.155 },
      { t: 7.333, cx: 0.5893, cy: 0.6059, rx: 0.0645, ry: 0.1581 },
      { t: 7.667, cx: 0.5869, cy: 0.6105, rx: 0.0682, ry: 0.1652 },
      { t: 8.0, cx: 0.5857, cy: 0.6107, rx: 0.0708, ry: 0.1699 },
      { t: 8.333, cx: 0.5856, cy: 0.6064, rx: 0.0684, ry: 0.1639 },
      { t: 8.667, cx: 0.5855, cy: 0.5988, rx: 0.0646, ry: 0.1544 },
      { t: 9.0, cx: 0.5855, cy: 0.5903, rx: 0.0651, ry: 0.1516 },
      { t: 9.333, cx: 0.5855, cy: 0.584, rx: 0.0668, ry: 0.1536 },
      { t: 9.667, cx: 0.5855, cy: 0.5789, rx: 0.0698, ry: 0.1518 },
      { t: 10.0, cx: 0.585, cy: 0.5776, rx: 0.0725, ry: 0.1499 },
    ],
  },
] as const;

/**
 * Computes the actual rendered CSS pixel rectangle of a `1912x1080` video
 * displayed inside an `object-cover` box (`object-position: 50% 50%`),
 * automatically inheriting any parent transforms already baked into `boxRect`.
 */
export function computeObjectCoverRect(
  boxRect: Pick<DOMRectReadOnly, "left" | "top" | "width" | "height">
): ProjectedFrameRect {
  const scale = Math.max(
    boxRect.width / SOURCE_VIDEO_WIDTH,
    boxRect.height / SOURCE_VIDEO_HEIGHT
  );
  const drawnWidth = SOURCE_VIDEO_WIDTH * scale;
  const drawnHeight = SOURCE_VIDEO_HEIGHT * scale;

  return {
    left: boxRect.left + (boxRect.width - drawnWidth) * 0.5,
    top: boxRect.top + (boxRect.height - drawnHeight) * 0.5,
    width: drawnWidth,
    height: drawnHeight,
  };
}

/**
 * Samples the interpolated normalized petal ellipse for a flower at `videoTimeSec`.
 */
export function sampleFlowerPose(
  profile: FlowerEmitterProfile,
  videoTimeSec: number
): SampledFlowerPose {
  const frames = profile.keyframes;
  const wrapped =
    ((videoTimeSec % SOURCE_VIDEO_DURATION_SEC) + SOURCE_VIDEO_DURATION_SEC) %
    SOURCE_VIDEO_DURATION_SEC;

  let a = frames[0];
  let b = frames[frames.length - 1];

  for (let i = 0; i < frames.length - 1; i++) {
    if (wrapped >= frames[i].t && wrapped <= frames[i + 1].t) {
      a = frames[i];
      b = frames[i + 1];
      break;
    }
  }

  const span = Math.max(b.t - a.t, 1e-4);
  const mix = Math.min(Math.max((wrapped - a.t) / span, 0), 1);

  return {
    cx: a.cx + (b.cx - a.cx) * mix,
    cy: a.cy + (b.cy - a.cy) * mix + profile.centerBiasY,
    rx: (a.rx + (b.rx - a.rx) * mix) * profile.rimScaleX,
    ry: (a.ry + (b.ry - a.ry) * mix) * profile.rimScaleY,
  };
}
