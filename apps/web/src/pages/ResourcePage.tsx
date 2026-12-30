import { useParams } from 'react-router'
import ResourceForm from '../components/ResourceForm'

/** Edit a resource — FE-003e (t_59303b60). The form reports a bad id itself. */
export default function ResourcePage() {
  const { id } = useParams<'id'>()
  return (
    <>
      <h1>Edit resource</h1>
      {/* Keyed by id: another resource gets a fresh form, never stale state. */}
      <ResourceForm key={id} resourceId={id ?? ''} />
    </>
  )
}
