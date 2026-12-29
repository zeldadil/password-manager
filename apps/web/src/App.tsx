import { createBrowserRouter } from 'react-router'
// react-router v7: the DOM RouterProvider lives in `react-router/dom` (it wires
// ReactDOM.flushSync for `flushSync` navigations), per the official v6 → v7 guide.
import { RouterProvider } from 'react-router/dom'
import { routes } from './routes'

const router = createBrowserRouter(routes)

function App() {
  return <RouterProvider router={router} />
}

export default App
