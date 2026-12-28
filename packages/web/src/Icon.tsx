import type { CSSProperties, ComponentType } from 'react'
import {
  SkinOutlined,
  BranchesOutlined,
  ApiOutlined,
  MobileOutlined,
  ControlOutlined,
  CodeOutlined,
  DesktopOutlined,
  CloudServerOutlined,
  PushpinOutlined,
  ArrowLeftOutlined,
  ArrowUpOutlined,
  DownOutlined,
  ReloadOutlined,
  AuditOutlined,
  AudioOutlined,
  BulbOutlined,
  CloseOutlined,
  CopyOutlined,
  DownloadOutlined,
  UploadOutlined,
  FileOutlined,
  EditOutlined,
  GlobalOutlined,
  ToolOutlined,
  FolderOutlined,
  FolderOpenOutlined,
  FolderAddOutlined,
  HomeOutlined,
  InboxOutlined,
  InfoCircleOutlined,
  MenuOutlined,
  MoreOutlined,
  EllipsisOutlined,
  UnorderedListOutlined,
  MessageOutlined,
  PaperClipOutlined,
  PlusOutlined,
  RightOutlined,
  SearchOutlined,
  SafetyOutlined,
  SendOutlined,
  SettingOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons'

function RoundedChevron({ className = '', style }: { className?: string; style?: CSSProperties; 'aria-hidden'?: boolean }) {
  return <span aria-hidden="true" className={`anticon ${className}`.trim()} style={style}>
    <svg viewBox="0 0 20 20" width="1em" height="1em" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m7.5 4.5 5.5 5.5-5.5 5.5"/></svg>
  </span>
}

function RightPanel({ className = '', style }: { className?: string; style?: CSSProperties; 'aria-hidden'?: boolean }) {
  return <span aria-hidden="true" className={`anticon ${className}`.trim()} style={style}>
    <svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="4" width="18" height="16" rx="2"/>
      <path d="M15 4v16"/>
      <path d="M15 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4Z" fill="currentColor" fillOpacity=".16" stroke="none"/>
    </svg>
  </span>
}

const icons = {
  desktop: DesktopOutlined,
  server: CloudServerOutlined,
  pin: PushpinOutlined,
  message: MessageOutlined,
  up: ArrowUpOutlined,
  down: DownOutlined,
  menu: MenuOutlined,
  close: CloseOutlined,
  plus: PlusOutlined,
  info: InfoCircleOutlined,
  folder: FolderOutlined,
  'folder-open': FolderOpenOutlined,
  'folder-add': FolderAddOutlined,
  search: SearchOutlined,
  archive: InboxOutlined,
  settings: SettingOutlined,
  activity: ThunderboltOutlined,
  copy: CopyOutlined,
  download: DownloadOutlined,
  upload: UploadOutlined,
  back: ArrowLeftOutlined,
  reload: ReloadOutlined,
  chevron: RightOutlined,
  'chevron-rounded': RoundedChevron,
  terminal: ThunderboltOutlined,
  code: CodeOutlined,
  palette: SkinOutlined,
  routes: BranchesOutlined,
  plugin: ApiOutlined,
  mobile: MobileOutlined,
  control: ControlOutlined,
  file: FileOutlined,
  edit: EditOutlined,
  web: GlobalOutlined,
  tool: ToolOutlined,
  spark: BulbOutlined,
  send: SendOutlined,
  home: HomeOutlined,
  more: MoreOutlined,
  ellipsis: EllipsisOutlined,
  tabs: RightPanel,
  details: UnorderedListOutlined,
  shield: SafetyOutlined,
  audit: AuditOutlined,
  microphone: AudioOutlined,
  attachment: PaperClipOutlined,
} satisfies Record<string, ComponentType<{ className?: string; style?: CSSProperties; 'aria-hidden'?: boolean }>>

export function Icon({ name, size = 18, className = '', style }: { name: keyof typeof icons; size?: number; className?: string; style?: CSSProperties }) {
  const Component = icons[name]
  return <Component aria-hidden={true} className={`pulse-icon ${className}`.trim()} style={{ fontSize: size, ...style }} />
}
