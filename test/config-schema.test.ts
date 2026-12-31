import { readFileSync } from 'fs';
import { join } from 'path';

const { layout } = JSON.parse(readFileSync(join(__dirname, '..', 'config.schema.json'), 'utf8'));

describe('config.schema.json', () => {
  // The Homebridge UI takes each item in an array's layout for a separate camera, so several would show a saved
  // camera without its details, next to an empty one.
  it('keeps all of a camera\'s settings in one group', () => {
    const cameras = layout.find((item: { key?: string }) => item.key === 'cameras');

    expect(cameras.items).toHaveLength(1);
    expect(cameras.items[0].type).toBe('section');
  });
});
