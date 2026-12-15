import type { HTMLAttributes, ReactNode } from "react";
import { AliIcon } from "./AliIcon";
import styles from "./ActionNotice.module.css";

interface ActionNoticeProps extends HTMLAttributes<HTMLDivElement> {
  tone?: "info" | "warning" | "error";
  heading?: ReactNode;
  actions: ReactNode;
}

export function ActionNotice({ tone = "info", heading, actions, children, className, ...props }: ActionNoticeProps) {
  return (
    <div role={tone === "error" ? "alert" : "status"} data-tone={tone}
      className={[styles.notice, className].filter(Boolean).join(" ")} {...props}>
      <div className={styles.lead}>
        <AliIcon name={tone} size={16} />
        {heading ? <strong>{heading}</strong> : children}
      </div>
      {heading && <div className={styles.description}>{children}</div>}
      <div className={styles.actions}>{actions}</div>
    </div>
  );
}
