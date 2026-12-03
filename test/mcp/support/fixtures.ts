// Valid-format UUIDs for e2e fixtures — widgets.get/widgets.delete input
// schemas require z.uuid(), so a simple id like "w-1" fails validation
// before a handler ever runs.
export const WIDGET_A_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
export const WIDGET_B_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
