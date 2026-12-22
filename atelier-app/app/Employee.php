<?php

namespace App;

use Illuminate\Foundation\Auth\User;

class Employee extends User
{
    protected $hidden = ['password'];

    public function isAdmin(): bool
    {
        return $this->role === 'admin';
    }

    /** Стадию заказа меняют и администратор, и мастер. */
    public function canMoveStages(): bool
    {
        return in_array($this->role, ['admin', 'master'], true);
    }
}
