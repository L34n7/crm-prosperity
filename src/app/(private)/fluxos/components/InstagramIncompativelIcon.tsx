"use client";

import { X } from "lucide-react";
import styles from "../fluxos.module.css";

export default function InstagramIncompativelIcon({ titulo }: { titulo?: string }) {
  return (
    <span className={styles.instagramUnsupportedIcon}
      role="img"
      aria-label="Indisponível no Instagram"
      title={titulo || "Este bloco não funciona no Instagram"}>
      <svg xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 24 24" width="15" height="15"
        fill="none" stroke="currentColor" strokeWidth="2"
        strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="2" y="2" width="20" height="20" rx="6"/>
        <circle cx="12" cy="12" r="4"/>
        <circle cx="17.5" cy="6.5" r="1" fill="currentColor" stroke="none"/>
      </svg>
      <X size={10} strokeWidth={3} className={styles.instagramUnsupportedX}/>
    </span>
  );
}
