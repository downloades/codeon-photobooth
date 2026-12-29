export type ShareContactChannelType =
  | "instagram"
  | "kakao"
  | "class_info"
  | "email"
  | "phone"
  | "link";

export interface ShareContactChannel {
  id: string;
  enabled: boolean;
  type: ShareContactChannelType;
  label: string;
  value: string;
  url: string;
}

export const CONTACT_CHANNEL_TYPES: {
  type: ShareContactChannelType;
  title: string;
  defaultLabel: string;
  valuePlaceholder: string;
  urlPlaceholder: string;
}[] = [
  {
    type: "instagram",
    title: "인스타그램",
    defaultLabel: "인스타그램 DM",
    valuePlaceholder: "@codeon_official (또는 아이디)",
    urlPlaceholder: "https://instagram.com/아이디",
  },
  {
    type: "kakao",
    title: "카카오톡 오픈채팅",
    defaultLabel: "카카오톡 오픈채팅",
    valuePlaceholder: "코드온 포토부스 문의방",
    urlPlaceholder: "https://open.kakao.com/o/...",
  },
  {
    type: "class_info",
    title: "담당자 반·이름",
    defaultLabel: "부스 담당자",
    valuePlaceholder: "예: 2학년 3반 홍길동",
    urlPlaceholder: "(링크 없으면 비워두세요)",
  },
  {
    type: "email",
    title: "이메일",
    defaultLabel: "이메일 문의",
    valuePlaceholder: "example@school.kr",
    urlPlaceholder: "mailto:example@school.kr",
  },
  {
    type: "phone",
    title: "전화 / 문자",
    defaultLabel: "전화/문자 문의",
    valuePlaceholder: "010-0000-0000",
    urlPlaceholder: "tel:010-0000-0000",
  },
  {
    type: "link",
    title: "기타 링크 / 안내",
    defaultLabel: "문의하기",
    valuePlaceholder: "구글폼, 에스크 등 안내 문구",
    urlPlaceholder: "https://...",
  },
];

export function getChannelPreset(type: ShareContactChannelType) {
  return CONTACT_CHANNEL_TYPES.find((c) => c.type === type) ?? CONTACT_CHANNEL_TYPES[5];
}

export function isSafeContactUrl(raw?: string | null): boolean {
  const url = (raw || "").trim().toLowerCase();
  if (!url) return false;
  return (
    url.startsWith("https://") ||
    url.startsWith("http://") ||
    url.startsWith("mailto:") ||
    url.startsWith("tel:")
  );
}
