import {createElement} from 'react'
import type {Backend} from '../backend'
import type {TFn} from '../i18n'
import {IconBucket, IconClock, IconInfo, IconLink} from '../ui/Icons'
import {remoteFs} from './remoteFs'
import type {PaneFs} from './FilePane'
import type {S3Dialog} from './S3Dialogs'

export const S3_PREFIX = 's3:'
export const isS3 = (hostId: string) => hostId.startsWith(S3_PREFIX)

const icon = (c: typeof IconLink) => createElement(c, {size: 14})

/**
 * An S3 storage in the file screen: the same calls as SFTP (paths are /bucket/key), without permissions, and with what
 * only S3 has in the menu: a share link, the properties and the versions of a file, and the settings of the bucket.
 * A read-only storage hides every item that would change it.
 */
export function s3Fs(be: Backend, t: TFn, sid: string, edited: Set<string>, readOnly: boolean, open: (d: S3Dialog) => void): PaneFs {
  const base = remoteFs(be, t, sid, edited)
  delete base.chmod
  if (readOnly) delete base.edit
  return {
    ...base,
    readOnly,
    noPermissions: true,
    newFolderLabel: cwd => (cwd === '/' ? t('New Bucket') : t('New Folder')),
    extra: (entry, cwd) => {
      const file = entry && !entry.is_dir ? entry : null
      const inBucket = cwd !== '/' ? cwd : entry?.is_dir ? entry.path : ''
      return [
        {key: 'share', label: t('Copy share link…'), icon: icon(IconLink), disabled: !file, onSelect: () => open({k: 'share', entry: file!})},
        {key: 'props', label: t('Properties…'), icon: icon(IconInfo), disabled: !file, onSelect: () => open({k: 'props', entry: file!})},
        {key: 'versions', label: t('Versions…'), icon: icon(IconClock), disabled: !file, onSelect: () => open({k: 'versions', entry: file!})},
        {key: 'bucket', label: t('Bucket settings…'), icon: icon(IconBucket), disabled: !inBucket, onSelect: () => open({k: 'bucket', path: inBucket})},
      ]
    },
  }
}
