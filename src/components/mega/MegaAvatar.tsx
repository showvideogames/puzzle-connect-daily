import { useState } from "react";
import { MEGA_INSECTS, type MegaRoomIdentity } from "./megaIdentityModel";

/** Room avatar is decorative: each use has the player's name alongside it. */
export function MegaAvatar({ identity, fallbackName }: {
  identity?: MegaRoomIdentity | null;
  fallbackName?: string;
}) {
  const [failedUrl, setFailedUrl] = useState<string>();
  const insect = identity?.kind === "guest"
    ? MEGA_INSECTS.find(([id]) => id === identity.avatar)
    : undefined;
  const url = insect ? `${import.meta.env.BASE_URL}mega/guests/${insect[0]}.png`
    : identity?.kind === "profile" ? identity.avatarUrl : undefined;
  const initial = [...((identity?.name || fallbackName || "").trim())][0]?.toLocaleUpperCase() || "?";
  return (
    <span className="mega-identity__avatar" aria-hidden="true">
      {url && url !== failedUrl
        ? <img src={url} alt="" width={40} height={40} referrerPolicy="no-referrer" draggable={false}
            onError={() => setFailedUrl(url)} />
        : (insect?.[2] ?? initial)}
    </span>
  );
}
