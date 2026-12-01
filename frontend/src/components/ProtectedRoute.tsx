import { Navigate } from 'react-router-dom'
import { useAuth } from '../hooks/useAuth'

export default function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { isAuthenticated, ready, mustChange } = useAuth()
  // A device with a stored sign-in can start right away; one without waits to hear whether its cookie still counts
  if (!ready && !isAuthenticated) return null
  if (!isAuthenticated) return <Navigate to="/login" replace />
  // An admin set a temporary password: the sign-in page asks for a new one first
  if (mustChange) return <Navigate to="/login" replace />
  return <>{children}</>
}
