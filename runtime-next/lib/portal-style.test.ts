import { describe, expect, it } from 'vitest';
import { intakeStarters } from '@fmweb/shared';
import { accentShare, accentStyle } from './portal-style';

const channels = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
const luminance = (color: number[]) => color
  .map((value) => value / 255)
  .map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
  .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index]!, 0);
const contrast = (text: string, accent: string) => {
  const share = accentShare(accent) / 100;
  const mixed = channels(accent).map((value, index) => value * share + channels('#0c1826')[index]! * (1 - share));
  return (luminance(channels(text)) + 0.05) / (luminance(mixed) + 0.05);
};

describe('the accent a customer picks', () => {
  it.each(['#ffffff', '#ffff00', '#ffee55', '#ffd500', '#ffc0cb', '#00ff00', '#00ffff', '#ff0000', '#000000'])(
    'keeps white and secondary text readable on %s', (accent) => {
      expect(contrast('#ffffff', accent)).toBeGreaterThanOrEqual(4.5);
      expect(contrast('#e6ecf2', accent)).toBeGreaterThanOrEqual(4.5);
    });

  it('leaves the colors of the templates as designed', () => {
    for (const starter of intakeStarters) {
      const accent = starter.example().definition.branding!.accentColor;
      expect(accentStyle(accent), starter.id).toEqual({ '--portal-accent': accent });
    }
  });
});
