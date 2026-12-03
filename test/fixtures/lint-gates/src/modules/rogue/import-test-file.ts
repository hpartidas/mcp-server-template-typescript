// Production source loading a spec file by import().
export async function load(): Promise<unknown> {
  return import('../widgets/widgets.service.spec');
}
