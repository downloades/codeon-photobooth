export function validateRecipientName(name: string): string | null {
  const trimmed = name.trim();
  const compact = trimmed.replace(/\s+/g, "");
  if (!compact) return "대표자 이름을 입력해 주세요.";
  if (!/^[가-힣a-zA-Z\s]+$/.test(trimmed)) return "한글 또는 영문만 입력할 수 있습니다.";
  if (compact.length < 2 || compact.length > 10) return "이름은 2~10자 사이로 입력해 주세요.";
  return null;
}

export function validateStudentId(studentId: string): string | null {
  if (!/^\d{5}$/.test(studentId.trim())) {
    return "학번은 숫자 5자리(예: 10305)로 입력해 주세요.";
  }
  return null;
}

export function validatePhone(phone: string): string | null {
  if (!/^010-\d{4}-\d{4}$/.test(phone.trim())) {
    return "전화번호는 010-0000-0000 형식으로 입력해 주세요.";
  }
  return null;
}
