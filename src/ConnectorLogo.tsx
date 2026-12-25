import { sourceLogos } from "./source-logos";

export default function ConnectorLogo({type, className = ""}: {type: string; className?: string}) {
  const logo = sourceLogos[type];
  return <span className={`service-logo ${className}`} aria-hidden="true">{logo ? <img src={logo} alt="" draggable={false} /> : type.slice(0,1).toUpperCase()}</span>;
}
