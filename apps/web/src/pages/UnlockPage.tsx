import MasterPasswordForm from '../auth/MasterPasswordForm'

/** Unlock screen after a lock: pm-v1 two-step unlock (FE-OPB-1, t_2d3834a5). */
export default function UnlockPage() {
  return <MasterPasswordForm variant="unlock" />
}
