import React from 'react'
import { Navigate, useLocation } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'

export default function ProtectedRoute({ children }) {
    const { user } = useAuth()
    const location = useLocation()

    // Remember where they were going, so an invite link still ends up in the room.
    if (!user) return <Navigate to="/auth" replace state={{ from: location.pathname }} />
    return children
}
