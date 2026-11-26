interface SiriFluidOrbProps {
  size?: "sm" | "md";
  label?: string;
}

/**
 * New-Siri / Apple-Intelligence inspired fluid violet light orb aligned with
 * Harmony Work's official portal fluid-light palette. Replaces the harsh
 * blinking block cursor during thinking and streaming.
 */
export default function SiriFluidOrb({ size = "sm", label }: SiriFluidOrbProps) {
  return (
    <span
      className={`siri-fluid-orb-wrap is-${size}`}
      role="status"
      aria-label={label ?? "小亨正在生成"}
    >
      <span className="siri-fluid-orb" aria-hidden="true">
        <span className="siri-fluid-orb-halo" />
        <span className="siri-fluid-orb-ring" />
        <span className="siri-fluid-orb-lobe is-a" />
        <span className="siri-fluid-orb-lobe is-b" />
        <span className="siri-fluid-orb-core" />
      </span>
      {label && size === "md" && <span className="siri-fluid-orb-label">{label}</span>}
    </span>
  );
}
