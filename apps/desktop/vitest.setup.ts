// The plain '@testing-library/jest-dom' entry only augments jest's global `jest.Matchers`
// namespace, which vitest's `Assertion` type doesn't share — matchers like toHaveAttribute
// and toBeInTheDocument worked at runtime (expect.extend registers them regardless) but failed
// `tsc --noEmit` wherever a test used them, since nothing declared them on vitest's own
// Assertion interface. The /vitest entry does both: registers the matchers AND augments
// `vitest`'s Assertion/AsymmetricMatchersContaining types (see
// node_modules/@testing-library/jest-dom/types/vitest.d.ts).
import '@testing-library/jest-dom/vitest';
