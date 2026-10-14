import type { ReadOnlyRecipe, ReadOnlyStep } from '@shared/types';
export function ReadOnlyCatalogStep({ step, downloads }: { step: ReadOnlyStep; downloads: ReadOnlyRecipe['downloads'] }) {
  switch (step.kind) {
    case 'artifact': case 'archive': case 'prefix-exec': {
      const pin = step.kind === 'prefix-exec' ? step.prefixExecArtifact : step.artifact;
      const file = downloads.find(d => d.artifact.id === pin.id && d.artifact.revision === pin.revision);
      return <div><p>Artifact {pin.id} · Revision {pin.revision}</p>
        {!file ? <p>Download metadata unavailable.</p> : 'kind' in file
          ? <><p>Original source: {file.originUrl}</p><p>{file.byteLength === undefined ? 'Size not pinned' : `${file.byteLength} bytes`} · SHA-256 {file.sha256}</p><p>Downloaded from the original source and checked against this SHA-256 before use.</p></>
          : <><p>{file.byteLength} bytes · SHA-256 {file.sha256}</p><p>Delivery {file.deliveryId} · {file.downloadPath}</p></>}
        {step.kind === 'prefix-exec' ? <><p>Arguments: {step.prefixExecArgs ?? 'None specified'}</p><p>Working directory: {typeof step.prefixExecWorkingDir === 'object' && step.prefixExecWorkingDir !== null ? `Unresolved instruction: ${step.prefixExecWorkingDir.text}` : step.prefixExecWorkingDir ?? 'Not specified'}</p></>
          : <p>{step.kind === 'archive' ? 'Extract destination' : 'Destination'}: {step.artifactDest || 'Installation directory'}</p>}
      </div>;
    }
    case 'launch-option': return <p>{step.target}: {step.launchOption}</p>;
    case 'proton-setting': return <p>{step.target}: {step.protonSetting}</p>;
    case 'config-edit': return <p>{step.configPathRoot}/{step.configFile} ({step.configFormat}): {step.configKey} = {step.configValue}</p>;
    case 'game-setting': return <p>{step.settingMenuPath}: {step.settingOption} = {step.settingValue}</p>;
    case 'deck-performance-setting': return <p>{step.deckSetting}: {step.deckValue}</p>;
    case 'manual': return <p className="whitespace-pre-wrap">{step.manualText}</p>;
    case 'prefix-dependency': return <p>{step.depProvider}: {step.depComponents.join(', ')}{step.depNote && ` — ${step.depNote}`}</p>;
    case 'firmware-setting': return <div><p>{step.firmwareSetting}: {step.firmwareValue}</p><p role="note">Warning: {step.firmwareWarning}</p></div>;
    default: { const unsupported: never = step; return unsupported; }
  }
}
