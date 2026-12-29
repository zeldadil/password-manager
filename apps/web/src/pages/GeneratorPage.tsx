import { PasswordGeneratorPanel } from '../components/PasswordGeneratorPanel'

/**
 * Standalone generator screen (FE-003f). There is no form to fill here, so the
 * panel is rendered without `onFill` and its "Fill form" button stays disabled;
 * the resource form (FE-003e) embeds the same panel with an `onFill` callback.
 */
export default function GeneratorPage() {
  return (
    <>
      <h1>Generator</h1>
      <PasswordGeneratorPanel />
    </>
  )
}
