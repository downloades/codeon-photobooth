import { useState } from "react";

const PRESET_DOMAINS = [
  "hanmail.net",
  "daum.net",
  "nate.com",
  "naver.com",
  "gmail.com",
  "hotmail.com",
  "korea.com",
];

export default function EmailSplitInput({
  value,
  onChange,
  required = false,
}: {
  value: string;
  onChange: (nextEmail: string) => void;
  required?: boolean;
}) {
  const [localPart = "", domainPart = ""] = value.includes("@") ? value.split("@", 2) : [value, ""];
  const isPreset = PRESET_DOMAINS.includes(domainPart);
  const [customMode, setCustomMode] = useState<boolean>(() => Boolean(domainPart && !isPreset));

  const selectValue = customMode ? "custom" : isPreset ? domainPart : "";

  const emit = (nextLocal: string, nextDomain: string) => {
    const l = nextLocal.replace(/\s+/g, "");
    const d = nextDomain.replace(/\s+/g, "");
    if (!l && !d) {
      onChange("");
      return;
    }
    onChange(`${l}@${d}`);
  };

  return (
    <div className="flex flex-wrap sm:flex-nowrap items-center gap-1.5">
      <input
        type="text"
        required={required}
        value={localPart}
        onChange={(e) => emit(e.target.value.replace(/@/g, ""), domainPart)}
        placeholder="아이디"
        className="min-w-0 flex-1 px-2.5 py-2 border border-stone-300 rounded-lg text-sm"
      />
      <span className="text-stone-500 font-semibold text-sm shrink-0">@</span>
      <input
        type="text"
        required={required}
        value={domainPart}
        readOnly={!customMode && isPreset}
        onChange={(e) => {
          setCustomMode(true);
          emit(localPart, e.target.value.replace(/@/g, ""));
        }}
        placeholder="도메인"
        className={`min-w-0 flex-1 px-2.5 py-2 border border-stone-300 rounded-lg text-sm ${
          !customMode && isPreset ? "bg-stone-50 text-stone-700" : "bg-white"
        }`}
      />
      <select
        value={selectValue}
        onChange={(e) => {
          const v = e.target.value;
          if (v === "") {
            setCustomMode(false);
            emit(localPart, "");
          } else if (v === "custom") {
            setCustomMode(true);
            emit(localPart, isPreset ? "" : domainPart);
          } else {
            setCustomMode(false);
            emit(localPart, v);
          }
        }}
        className="w-full sm:w-28 px-2 py-2 border border-stone-300 rounded-lg text-sm bg-white shrink-0"
      >
        <option value="">선택</option>
        {PRESET_DOMAINS.map((d) => (
          <option key={d} value={d}>
            {d}
          </option>
        ))}
        <option value="custom">직접입력</option>
      </select>
    </div>
  );
}
