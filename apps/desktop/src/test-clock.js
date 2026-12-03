/* global process */
// Test-only clock shim. With TEST_NOW=<ISO instant, local time> set, "now"
// starts at that instant and keeps advancing. No-op when TEST_NOW is unset.
const target = process.env.TEST_NOW;
if (target) {
  const RealDate = globalThis.Date;
  const OFFSET = RealDate.parse(target) - RealDate.now();
  if (!Number.isNaN(OFFSET)) {
    class ShiftedDate extends RealDate {
      constructor(...args) {
        if (args.length === 0) super(RealDate.now() + OFFSET);
        else super(...args);
      }
      static now() { return RealDate.now() + OFFSET; }
    }
    globalThis.Date = ShiftedDate;
  }
}
