// Bypass 4: a repository that does not extend BaseRepository.
export class NotExtendingRepository {
  find(): string {
    return 'not wrapped in call.start/call.end';
  }
}
