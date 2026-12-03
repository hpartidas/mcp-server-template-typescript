// Production source importing a test file, which is outside the gates.
import * as helper from './helper.test';

export const probe: unknown = helper;
