import { count, createPace, sharpness, type Pace } from "../src/scene/pace";

/** How often the scene asks for fewer pixels while it draws at one speed. */
function run(pace: Pace, rate: number, seconds: number): number {
  let asked = 0;
  for (let frame = 0; frame < rate * seconds; frame++) asked += count(pace, 1 / rate) ? 1 : 0;
  return asked;
}

it("keeps every pixel at sixty, and at the thirty a phone allows while it saves power", () => {
  expect(run(createPace(), 60, 20)).toBe(0);
  expect(run(createPace(), 30, 20)).toBe(0);
});

it("asks for fewer pixels when the phone can't keep up", () => {
  expect(run(createPace(), 20, 10)).toBeGreaterThan(0);
  expect(run(createPace(), 2, 10)).toBeGreaterThan(0);
});

it("forgives a slow start and a single hiccup", () => {
  const pace = createPace();
  expect(run(pace, 10, 1)).toBe(0);
  expect(run(pace, 60, 5)).toBe(0);
  expect(count(pace, 0.4)).toBe(false);
  expect(run(pace, 60, 5)).toBe(0);
});

it("doesn't count time spent in the background", () => {
  const pace = createPace();
  run(pace, 60, 5);
  expect(count(pace, 600)).toBe(false);
  expect(run(pace, 60, 5)).toBe(0);
});

it("gives each new sharpness time to prove itself", () => {
  const pace = createPace();
  let waited = 0;
  while (!count(pace, 0.1)) waited += 0.1;
  expect(waited).toBeGreaterThan(1);
  expect(run(pace, 10, 1)).toBe(0);
});

it("only ever gets less sharp, down to one pixel per point", () => {
  expect([...sharpness].sort((one, other) => other - one)).toEqual([...sharpness]);
  expect(sharpness[0]).toBe(3);
  expect(sharpness.at(-1)).toBe(1);
});
