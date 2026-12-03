import { NotFoundError } from '@/common/exceptions';

import type { Widget } from './widgets.model';
import type { WidgetsRepository } from './widgets.repository';
import { WidgetsService } from './widgets.service';

const OWNER = 'user-1';

const WIDGET: Widget = {
  id: 'w-1',
  name: 'gizmo',
  createdAt: '2026-07-01T12:00:00.000Z',
};

const repositoryMock = {
  create: jest.fn(),
  find_by_id_for_owner: jest.fn(),
  delete_by_id_for_owner: jest.fn(),
  count_for_owner: jest.fn(),
};

function makeService(): WidgetsService {
  return new WidgetsService(repositoryMock as unknown as WidgetsRepository);
}

describe('WidgetsService', () => {
  it('creates a widget through the repository, scoped to the owner', async () => {
    repositoryMock.create.mockResolvedValue(WIDGET);

    await expect(
      makeService().create_widget({ name: 'gizmo' }, OWNER)
    ).resolves.toEqual(WIDGET);
    expect(repositoryMock.create).toHaveBeenCalledWith(
      { name: 'gizmo' },
      OWNER
    );
  });

  it('returns an existing widget owned by the caller', async () => {
    repositoryMock.find_by_id_for_owner.mockResolvedValue(WIDGET);

    await expect(makeService().get_widget('w-1', OWNER)).resolves.toEqual(
      WIDGET
    );
    expect(repositoryMock.find_by_id_for_owner).toHaveBeenCalledWith(
      'w-1',
      OWNER
    );
  });

  it('throws NotFoundError for a missing widget', async () => {
    repositoryMock.find_by_id_for_owner.mockResolvedValue(null);

    await expect(makeService().get_widget('missing', OWNER)).rejects.toThrow(
      NotFoundError
    );
  });

  it('throws NotFoundError for a widget owned by a different caller', async () => {
    // The repository itself filters by owner, so a cross-owner lookup
    // resolves null exactly like a missing id — caller isolation is proven
    // at the repository query, not by a service-level identity check.
    repositoryMock.find_by_id_for_owner.mockResolvedValue(null);

    await expect(
      makeService().get_widget('w-1', 'someone-else')
    ).rejects.toThrow(NotFoundError);
    expect(repositoryMock.find_by_id_for_owner).toHaveBeenCalledWith(
      'w-1',
      'someone-else'
    );
  });

  it('deletes an existing widget owned by the caller', async () => {
    repositoryMock.delete_by_id_for_owner.mockResolvedValue(true);

    await expect(
      makeService().delete_widget('w-1', OWNER)
    ).resolves.toBeUndefined();
    expect(repositoryMock.delete_by_id_for_owner).toHaveBeenCalledWith(
      'w-1',
      OWNER
    );
  });

  it('throws NotFoundError when deleting a missing widget', async () => {
    repositoryMock.delete_by_id_for_owner.mockResolvedValue(false);

    await expect(makeService().delete_widget('missing', OWNER)).rejects.toThrow(
      NotFoundError
    );
  });

  it('counts widgets owned by the caller', async () => {
    repositoryMock.count_for_owner.mockResolvedValue(3);

    await expect(makeService().count_widgets(OWNER)).resolves.toBe(3);
    expect(repositoryMock.count_for_owner).toHaveBeenCalledWith(OWNER);
  });
});
