import {
  WHEEL_FRONT_Z,
  WHEEL_REAR_Z,
  WHEEL_HUB_X_FRONT,
  WHEEL_HUB_X_REAR,
  WHEEL_RADIUS_FRONT,
  WHEEL_RADIUS_REAR,
} from '../config';

export interface WheelLayout {
  name: 'FL' | 'FR' | 'RL' | 'RR';
  side: 'left' | 'right';
  axle: 'front' | 'rear';
  /** Wielhart (midden van de band) in rust, model-space. */
  rest: [number, number, number];
  /** Uniforme schaal van Wheel.glb. */
  scale: number;
  radius: number;
  width: number;
}

/** Gemeten afmetingen van Wheel.glb (ongeschaald). */
export interface WheelModelDims {
  radius: number;
  width: number;
  /** X-positie van het bandmidden t.o.v. de oorsprong (naaf); negatief = naar binnen. */
  centerX: number;
}

const BASE: Pick<WheelLayout, 'name' | 'side' | 'axle'>[] = [
  { name: 'FL', side: 'left', axle: 'front' },
  { name: 'FR', side: 'right', axle: 'front' },
  { name: 'RL', side: 'left', axle: 'rear' },
  { name: 'RR', side: 'right', axle: 'rear' },
];

export function computeWheelLayout(model: WheelModelDims): WheelLayout[] {
  return BASE.map((b) => {
    const front = b.axle === 'front';
    const radius = front ? WHEEL_RADIUS_FRONT : WHEEL_RADIUS_REAR;
    const scale = radius / model.radius;
    const hubX = front ? WHEEL_HUB_X_FRONT : WHEEL_HUB_X_REAR;
    const sign = b.side === 'left' ? 1 : -1;
    const centerX = sign * (hubX + model.centerX * scale);
    return {
      ...b,
      rest: [centerX, radius, front ? WHEEL_FRONT_Z : WHEEL_REAR_Z],
      scale,
      radius,
      width: model.width * scale,
    };
  });
}
