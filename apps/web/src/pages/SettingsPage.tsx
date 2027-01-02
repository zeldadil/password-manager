import { Link } from 'react-router'

export default function SettingsPage() {
  return (
    <>
      <h1>Settings</h1>
      <ul className="settings-list">
        <li>
          <Link to="/settings/change-password">Change master password</Link>
        </li>
        <li>
          <Link to="/import">Import passwords from Firefox or Chrome</Link>
        </li>
      </ul>
    </>
  )
}
