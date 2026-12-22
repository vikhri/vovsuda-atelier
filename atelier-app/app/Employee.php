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
}
