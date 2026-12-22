<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration {
    public function up(): void
    {
        Schema::create('employees', function (Blueprint $table) {
            $table->id();
            $table->string('email')->unique();
            $table->string('password');
            $table->string('role');
            $table->timestamps();
        });

        Schema::create('orders', function (Blueprint $table) {
            $table->id();
            $table->uuid('uuid')->unique();
            $table->string('customer');
            $table->string('phone');
            $table->string('garment');
            $table->date('due')->index();
            $table->text('notes')->nullable();
            $table->unsignedBigInteger('price');
            $table->unsignedBigInteger('deposit');
            $table->foreignId('created_by')->constrained('employees');
            $table->timestamp('created_at');
        });

        Schema::create('payments', function (Blueprint $table) {
            $table->uuid('uuid')->primary();
            $table->foreignId('order_id')->constrained();
            $table->unsignedBigInteger('amount');
            $table->foreignId('created_by')->constrained('employees');
            $table->timestamp('created_at');
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('payments');
        Schema::dropIfExists('orders');
        Schema::dropIfExists('employees');
    }
};
